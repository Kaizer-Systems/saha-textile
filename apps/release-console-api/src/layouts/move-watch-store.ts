import { type LayoutWatch, layoutWatchSchema } from '@saha-textile/release-console-contracts';

import { oneStep } from '../store/one-step.js';

import type { DatabaseSync } from 'node:sqlite';

/**
 * What the move watch keeps in the console's database (round-7 brief part C), so a restart neither forgets the hour
 * before a switch nor a watch's verdict: the shop's job queues read each minute, and each move's latest watch.
 */
const TABLES = `CREATE TABLE IF NOT EXISTS move_watch_jobs (env TEXT NOT NULL, ts INTEGER NOT NULL, queues TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS move_watch_jobs_env ON move_watch_jobs (env, ts);
CREATE TABLE IF NOT EXISTS move_watch (run_id INTEGER PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL);`;
/** Job readings older than this are let go (the hour before a switch, and the 30 minutes after it). */
export const JOBS_KEEP_MS = 3 * 3_600_000;

/** One queue's counts at one reading (the shop API's /ops/jobs). */
export interface QueueReading {
	queue: string;
	waiting: number;
	failed: number;
	completed: number;
}
export interface JobsReading {
	ts: number;
	queues: QueueReading[];
}

const made = new WeakSet<DatabaseSync>();
function ready(db: DatabaseSync): DatabaseSync {
	if (!made.has(db)) {
		db.exec(TABLES);
		// Made inside a step, they are there only once the step is kept: asked again next time.
		if (!db.isTransaction) made.add(db);
	}
	return db;
}

/** Environments are kept by `<project>/<repository>/<environment>`. */
export const envKey = (p: string, r: string, env: string): string => `${p}/${r}/${env}`;

export function addJobs(db: DatabaseSync, env: string, reading: JobsReading): void {
	ready(db);
	oneStep(db, () => {
		db.prepare('INSERT INTO move_watch_jobs (env, ts, queues) VALUES (?, ?, ?)').run(
			env,
			reading.ts,
			JSON.stringify(reading.queues),
		);
		db.prepare('DELETE FROM move_watch_jobs WHERE ts < ?').run(reading.ts - JOBS_KEEP_MS);
	});
}

/** An environment's job readings from `from` on, oldest first. */
export function jobsSince(db: DatabaseSync, env: string, from: number): JobsReading[] {
	return (
		ready(db)
			.prepare('SELECT ts, queues FROM move_watch_jobs WHERE env = ? AND ts >= ? ORDER BY ts')
			.all(env, from) as { ts: number; queues: string }[]
	).map((r) => ({ ts: r.ts, queues: JSON.parse(r.queues) as QueueReading[] }));
}

export function saveWatch(db: DatabaseSync, watch: LayoutWatch, at: number): void {
	ready(db)
		.prepare('INSERT OR REPLACE INTO move_watch (run_id, json, at) VALUES (?, ?, ?)')
		.run(watch.runId, JSON.stringify(watch), at);
}

/** A move's latest watch, or null before its switch has finished. */
export function watchOf(db: DatabaseSync, runId: number): LayoutWatch | null {
	const row = ready(db).prepare('SELECT json FROM move_watch WHERE run_id = ?').get(runId) as
		{ json: string } | undefined;
	return row ? layoutWatchSchema.parse(JSON.parse(row.json)) : null;
}

/**
 * Environments where a move was just started or seen running (LayoutsService), looked at every few seconds by the
 * watch rather than every few minutes, so Redis's switch puts the admin's banner up in time.
 */
export const movesNow = new Set<string>();
