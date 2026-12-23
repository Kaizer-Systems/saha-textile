import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import {
	type BackupEvent,
	CHECKS_KEPT,
	type CheckBeat,
	backupEventSchema,
	checkBeatSchema,
} from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { dataDir } from '../store/console-store.js';

const fileSchema = z.object({
	checks: z.record(z.string(), z.array(z.object({ at: z.number(), beat: checkBeatSchema }))).default({}),
	backups: z.record(z.string(), z.array(backupEventSchema)).default({}),
});
type HistoryFile = z.infer<typeof fileSchema>;

/** Two results closer than this are one check: the minute's own check and a page that checked on opening. */
const SAME_CHECK_MS = 45_000;
/** Nights of backups kept per server (the Data page shows the last seven). */
const BACKUPS_KEPT = 30;
/** The file is written this long after the first change, not on every result (and at once when stopping). */
const SAVE_AFTER_MS = 5 * 60_000;
/** A check nothing ran for this long is forgotten (a container that is gone, an address no longer listed). */
const CHECK_GONE_MS = 24 * 3600_000;
/** A server that reported no backup for this long is forgotten (its agent was removed). */
const BACKUPS_GONE_MS = BACKUPS_KEPT * 24 * 3600_000;

/** An address's answer as Uptime reads it: passed, slow (over 3 s), or failed. */
export function uptimeBeat(r: { status: number; ms: number }): CheckBeat {
	if (r.status < 200 || r.status >= 400) return 'failed';
	return r.ms > 3000 ? 'slow' : 'ok';
}

/** This computer's stack API as `/health/ready` answers it: nothing to check while the stack does not run. */
export function stackBeat(a: { status?: number; body: unknown } | null | undefined): CheckBeat {
	if (!a) return 'none';
	if ((a.status ?? 500) >= 400) return 'failed';
	const body = a.body && typeof a.body === 'object' ? (a.body as Record<string, unknown>) : {};
	return body['status'] === 'degraded' ? 'slow' : 'ok';
}

/** The stack's API in a word, as `/health/ready` answers it. */
export function shopWords(a: { status?: number; body: unknown } | null | undefined): string {
	if (!a) return 'not running';
	if ((a.status ?? 500) >= 400) return `answered ${a.status ?? 500}`;
	const body = a.body && typeof a.body === 'object' ? (a.body as Record<string, unknown>) : {};
	return typeof body['status'] === 'string' && body['status'] ? body['status'] : 'ok';
}

/**
 * The console's own history of its checks (round of 7 Dec 2026, part G: "the console keeps the last 60 results per
 * check"): every address Uptime checks, this computer's stack, each environment's servers, the containers, the open
 * alerts and the Health parts, and each server's nightly backups as its agent reported them. Kept in memory and in one
 * small file in the console's data folder (`check-history.json`, owner-only), so the beats survive a restart.
 */
export class CheckHistory {
	private state: HistoryFile | null = null;
	private timer: NodeJS.Timeout | null = null;
	private readonly log = new Logger(CheckHistory.name);
	now: () => number = Date.now;

	constructor(private readonly dir: () => string = dataDir) {}

	private file(): string {
		return join(this.dir(), 'check-history.json');
	}

	private load(): HistoryFile {
		if (this.state) return this.state;
		let read: HistoryFile;
		try {
			read = fileSchema.parse(JSON.parse(readFileSync(this.file(), 'utf8')));
		} catch {
			// No file yet, or one this version cannot read: the beats start again.
			read = { checks: {}, backups: {} };
		}
		this.state = read;
		return read;
	}

	/** Adds a check's result; one within 45 s of the last replaces it. */
	record(id: string, beat: CheckBeat, at = Date.now()): void {
		const s = this.load();
		const list = s.checks[id] ?? [];
		const last = list[list.length - 1];
		if (last && at - last.at < SAME_CHECK_MS) list[list.length - 1] = { at, beat };
		else list.push({ at, beat });
		s.checks[id] = list.slice(-CHECKS_KEPT);
		this.later();
	}

	/** A check's last results, oldest first, with `none` in front up to `n`, and when it last ran. */
	beats(id: string, n = CHECKS_KEPT): { beats: CheckBeat[]; lastAt: string | null } {
		const list = (this.load().checks[id] ?? []).slice(-n);
		const last = list[list.length - 1];
		return {
			beats: [...Array.from({ length: n - list.length }, () => 'none' as const), ...list.map((x) => x.beat)],
			lastAt: last ? new Date(last.at).toISOString() : null,
		};
	}

	/** Adds a night's backup once (the agent repeats its last state in every frame). */
	recordBackup(key: string, event: BackupEvent): void {
		const s = this.load();
		const list = s.backups[key] ?? [];
		if (list.some((e) => e.at === event.at && e.ok === event.ok)) return;
		s.backups[key] = [...list, event].sort((a, b) => a.at.localeCompare(b.at)).slice(-BACKUPS_KEPT);
		this.later();
	}

	/** A server's backups, newest first. */
	backups(key: string): BackupEvent[] {
		return [...(this.load().backups[key] ?? [])].reverse();
	}

	/** Every server that reported a backup: `<environment>/<server>`. */
	backupKeys(): string[] {
		return Object.keys(this.load().backups).sort();
	}

	/** Forgets the checks nothing ran for a day and the servers with no backup in 30 days. */
	private prune(s: HistoryFile): void {
		const now = this.now();
		// A list the file held empty is nothing to keep either.
		for (const [id, list] of Object.entries(s.checks)) {
			const last = list.at(-1);
			if (!last || now - last.at > CHECK_GONE_MS) delete s.checks[id];
		}
		for (const [key, list] of Object.entries(s.backups)) {
			const last = list.at(-1);
			if (!last || now - Date.parse(last.at) > BACKUPS_GONE_MS) delete s.backups[key];
		}
	}

	/**
	 * Writes the file now, owner-only, through a temp file renamed over it (a write cut short never leaves half a
	 * file). A write that fails (a full or read-only disk) is logged and tried again at the next change: the console
	 * keeps running and keeps its beats in memory.
	 */
	save(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		const s = this.load();
		this.prune(s);
		const file = this.file();
		try {
			mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
			writeFileSync(`${file}.tmp`, JSON.stringify(s), { mode: 0o600 });
			chmodSync(`${file}.tmp`, 0o600);
			renameSync(`${file}.tmp`, file);
		} catch (err) {
			this.log.warn(`check-history.json could not be written: ${(err as Error).message}`);
		}
	}

	/** Writes what is waiting to be written (the API is stopping). */
	flush(): void {
		if (this.timer) this.save();
	}

	private later(): void {
		if (this.timer) return;
		this.timer = setTimeout(() => this.save(), SAVE_AFTER_MS);
		this.timer.unref();
	}
}

/** The one history the console API keeps (the Uptime screen and the minute's checks both write to it). */
export const CHECKS = new CheckHistory();
