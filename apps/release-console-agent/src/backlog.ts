import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { AGENT_BACKLOG_MS, agentEnvelopeSchema } from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import type { Buffered } from './buffer.js';

/** One frame per 30 seconds goes to the disk. */
export const SLOT_MS = 30_000;
const HOUR_MS = 60 * 60_000;
/** The newest frame the console took is written down at most this often (and its loss only resends one frame). */
export const TAKEN_EVERY_MS = 30_000;
/** Past this size the oldest hours go first, whatever their age (a full disk helps no one). */
export const BACKLOG_MAX_BYTES = 256 * 1024 * 1024;

const lineSchema = z.object({
	seq: z.number().int().min(0),
	at: z.number().int(),
	envelope: agentEnvelopeSchema,
});

/** An hour's file name: its start, as `YYYY-MM-DDTHH`, plain or compressed once the hour is over. */
const HOUR_FILE = /^(\d{4}-\d{2}-\d{2}T\d{2})\.jsonl(\.gz)?$/;
const hourOf = (at: number) => new Date(Math.floor(at / HOUR_MS) * HOUR_MS).toISOString().slice(0, 13);
const startOf = (hour: string) => Date.parse(`${hour}:00:00.000Z`);
/** The hour a listed file holds (names() lists only hour files). */
const hourIn = (name: string) => (HOUR_FILE.exec(name) as RegExpExecArray)[1] as string;

/** The frames the console has not taken, kept where they survive the console being away (and the agent restarting). */
export interface Backlog {
	/** When the newest frame the console took was read (ms); nothing at or before it is sent again. */
	readonly taken: number;
	/** The console took (or refused) the frame read at `at`. */
	take(at: number): void;
	/** Up to `limit` kept frames read after `after` and before `before`, oldest first. */
	between(after: number, before: number, limit: number): Buffered[];
	/** Writes down `taken` now (the link stops). */
	flush(): void;
}

/** Keeps nothing: a link without a disk of its own (tests, or a run with no backlog folder). */
export class NoBacklog implements Backlog {
	taken = 0;
	take(at: number): void {
		this.taken = Math.max(this.taken, at);
	}
	between(): Buffered[] {
		return [];
	}
	flush(): void {
		// Nothing is kept.
	}
}

/**
 * The agent's durable backlog (Servers Anywhere brief C1, owner msg 39): one signed frame per 30 seconds, marked as
 * backlog, written to the agent's own small volume as it is read, for 7 days. Whatever the console has not taken
 * travels, oldest first, when it answers again: after a night with the Mac asleep, or while the console moves between
 * its server and the Mac. One file per hour (`frames/2026-12-06T09.jsonl`, compressed once the hour is over), so the
 * 7 days and the size cap let go of whole hours. The newest frame the console took is kept in `taken`. Nothing here
 * ever stops the agent: a disk that cannot be written only means nothing is kept.
 */
export class DiskBacklog implements Backlog {
	private readonly frames: string;
	private takenAt = 0;
	private writtenAt = Number.NEGATIVE_INFINITY;
	private lastSlot = Number.NEGATIVE_INFINITY;
	private openHour = '';
	/** The number the next frame should carry: past every frame on the disk, so answers never mix them up. */
	readonly nextSeq: number;
	private cache: { name: string; items: Buffered[] } | null = null;

	constructor(
		private readonly dir: string,
		private readonly now: () => number,
		private readonly maxBytes = BACKLOG_MAX_BYTES,
	) {
		this.frames = join(dir, 'frames');
		try {
			mkdirSync(this.frames, { recursive: true });
		} catch {
			// A folder that cannot be made reads as empty, and nothing is kept.
		}
		this.takenAt = Number(this.readText(join(dir, 'taken'))) || 0;
		const names = this.names();
		const newest = names.at(-1);
		const last = newest === undefined ? undefined : this.read(newest).at(-1);
		this.nextSeq = last === undefined ? 0 : last.seq + 1;
		if (last) this.lastSlot = Math.floor(last.at / SLOT_MS);
		// The newest plain file stays open (this hour may go on in it); an older hour's is closed at the next frame.
		this.openHour = newest !== undefined && !newest.endsWith('.gz') ? hourIn(newest) : '';
		this.tidy();
	}

	get taken(): number {
		return this.takenAt;
	}

	take(at: number): void {
		if (at <= this.takenAt) return;
		this.takenAt = at;
		if (this.now() - this.writtenAt >= TAKEN_EVERY_MS) this.flush();
	}

	/** Writes down the newest frame the console took, now. */
	flush(): void {
		this.writtenAt = this.now();
		try {
			const file = join(this.dir, 'taken');
			writeFileSync(`${file}.new`, String(this.takenAt));
			renameSync(`${file}.new`, file);
		} catch {
			// Not written: after a restart a few frames the console already took travel again and are refused.
		}
	}

	/** Keeps a frame (already signed as backlog) when it is the first of its 30 seconds. */
	keep(item: Buffered): void {
		const slot = Math.floor(item.at / SLOT_MS);
		if (slot <= this.lastSlot) return;
		this.lastSlot = slot;
		const hour = hourOf(item.at);
		if (hour !== this.openHour) {
			this.openHour = hour;
			this.tidy();
		}
		try {
			appendFileSync(join(this.frames, `${hour}.jsonl`), `${JSON.stringify(item)}\n`);
			if (this.cache?.name === `${hour}.jsonl`) this.cache = null;
		} catch {
			// The disk is full or read only: the frame still goes live; only its kept copy is lost.
		}
	}

	between(after: number, before: number, limit: number): Buffered[] {
		const out: Buffered[] = [];
		for (const name of this.names()) {
			const start = startOf(hourIn(name));
			if (start + HOUR_MS <= after) continue;
			if (start >= before || out.length >= limit) break;
			for (const item of this.read(name))
				if (item.at > after && item.at < before && out.length < limit) out.push(item);
		}
		return out;
	}

	/** Closes the hours that are over (compressed), then lets go of hours past 7 days, and of the oldest past the cap. */
	private tidy(): void {
		const cutoff = this.now() - AGENT_BACKLOG_MS;
		try {
			for (const name of this.names()) {
				const hour = hourIn(name);
				const path = join(this.frames, name);
				if (startOf(hour) + HOUR_MS <= cutoff) rmSync(path, { force: true });
				else if (!name.endsWith('.gz') && hour !== this.openHour) {
					// Appended: a second part for the same hour (a crash mid-way) adds to it, never replaces it.
					appendFileSync(`${path}.gz`, gzipSync(readFileSync(path)));
					rmSync(path, { force: true });
				}
			}
			let total = 0;
			const sized = this.names()
				.map((name) => ({ name, bytes: statSync(join(this.frames, name)).size }))
				.reverse();
			for (const { name, bytes } of sized) {
				total += bytes;
				if (total > this.maxBytes) rmSync(join(this.frames, name), { force: true });
			}
		} catch {
			// Tidied next hour.
		}
		this.cache = null;
	}

	/** The hour files, oldest first. */
	private names(): string[] {
		try {
			return readdirSync(this.frames)
				.filter((name) => HOUR_FILE.test(name))
				.sort();
		} catch {
			return [];
		}
	}

	/** One hour's frames, oldest first; a line cut short by a crash, or not a frame, is skipped. */
	private read(name: string): Buffered[] {
		if (this.cache?.name === name) return this.cache.items;
		let text = '';
		try {
			const raw = readFileSync(join(this.frames, name));
			text = (name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
		} catch {
			// Unreadable: as if empty.
		}
		const items = text.split('\n').flatMap((line) => {
			try {
				const parsed = lineSchema.safeParse(JSON.parse(line));
				return parsed.success ? [parsed.data] : [];
			} catch {
				return [];
			}
		});
		this.cache = { name, items };
		return items;
	}

	private readText(path: string): string {
		try {
			return readFileSync(path, 'utf8');
		} catch {
			return '';
		}
	}
}
