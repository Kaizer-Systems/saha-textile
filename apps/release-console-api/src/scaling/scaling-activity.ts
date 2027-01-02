import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
	type AgentFrame,
	SCALING_ACTIVITY_DAYS,
	type ScalingActivityRow,
	scalingActivityRowSchema,
} from '@saha-textile/release-console-contracts';

import { AgentRegistry } from '../agents/agent-registry.js';
import { ConsoleStore } from '../store/console-store.js';

import type { ScalerAlert } from '@saha-textile/release-console-contracts/scaler';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Scaling › Activity's own lines from the servers' scalers (droplet brief picture 5): each decision a scaler made to add
 * or remove a copy (asked for in mode on, written only in watch mode) and each of its alerts, kept 90 days in the
 * console's database as they arrive in the agents' frames. A decision or an alert is kept once, by its own time.
 */
const TABLE = `CREATE TABLE IF NOT EXISTS scaling_activity (env TEXT NOT NULL, server TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, part TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (env, server, at, kind, part));
CREATE INDEX IF NOT EXISTS scaling_activity_env ON scaling_activity (env, at);`;
const DAY_MS = 86_400_000;
/** The same decision repeated within this long is kept once (the shortest cool-down after a change, 5 minutes). */
const SAME_DECISION_MS = 5 * 60_000;

const made = new WeakSet<DatabaseSync>();
function ready(db: DatabaseSync): DatabaseSync {
	if (!made.has(db)) {
		db.exec(TABLE);
		made.add(db);
	}
	return db;
}

/** An alert's kind in Activity's words. */
const ALERT_WORDS: Record<ScalerAlert['kind'], string> = {
	scaled: 'scaled',
	'server-full': 'server full',
	'at-max': 'at its maximum',
	'queue-long': 'queue long',
	'copy-failing': 'copy failing',
	'copy-back': 'copy back',
	refused: 'refused',
	'server-out': 'server out of rotation',
	'server-back': 'server back in rotation',
	'server-kept': 'server kept in rotation',
};
const ALERT_TONES: Record<ScalerAlert['level'], ScalingActivityRow['result']['tone']> = {
	info: 'c',
	warning: 'a',
	red: 'r',
};

/** The lines one frame adds: its parts' decisions to change copies, and its alerts. */
export function linesOf(frame: AgentFrame): { kind: string; part: string; row: ScalingActivityRow }[] {
	const s = frame.scaler;
	if (!s) return [];
	const out: { kind: string; part: string; row: ScalingActivityRow }[] = [];
	for (const [part, state] of Object.entries(s.parts)) {
		const d = state.lastDecision;
		if (!d || d.action === 'none') continue;
		const to = state.running + (d.action === 'up' ? 1 : -1);
		out.push({
			kind: 'decision',
			part,
			row: {
				at: d.at,
				kind: d.asked ? 'change' : 'watch',
				part,
				change: `${d.asked ? '' : 'would '}${state.running} → ${to}`,
				why: d.reason,
				by: 'scaler',
				result: d.asked ? { text: 'asked the server', tone: 'g' } : { text: 'watch only', tone: 'c' },
				url: null,
			},
		});
	}
	for (const a of s.alerts) {
		const refused = a.kind === 'server-full' || a.kind === 'refused';
		out.push({
			kind: a.kind,
			// A watcher's alert names the server it is about, so two servers' alerts in one second are two lines.
			part: a.part ?? (a.server ? `server:${a.server}` : '-'),
			row: {
				at: a.at,
				kind: refused ? 'refused' : a.kind === 'scaled' ? 'change' : 'alert',
				part: a.part ?? a.server ?? 'server',
				change: ALERT_WORDS[a.kind],
				why: a.text,
				by: 'scaler',
				result: refused
					? { text: 'refused · alert sent', tone: 'a' }
					: { text: a.level === 'info' ? 'info' : a.level, tone: ALERT_TONES[a.level] },
				url: null,
			},
		});
	}
	return out;
}

@Injectable()
export class ScalingActivity implements OnModuleInit, OnModuleDestroy {
	now: () => number = Date.now;
	private stop: (() => void) | null = null;

	constructor(
		@Inject(AgentRegistry) private readonly agents: Pick<AgentRegistry, 'onFrame' | 'view'>,
		private readonly store: ConsoleStore,
	) {}

	onModuleInit(): void {
		this.stop = this.agents.onFrame((environment) => this.record(environment));
	}

	onModuleDestroy(): void {
		this.stop?.();
		this.stop = null;
	}

	/** Keeps what the environment's newest frames add, and lets lines older than 90 days go. */
	record(environment: string): void {
		const db = ready(this.store.db());
		const insert = db.prepare(
			'INSERT OR IGNORE INTO scaling_activity (env, server, at, kind, part, json) VALUES (?, ?, ?, ?, ?, ?)',
		);
		const latest = db.prepare(
			"SELECT at, json FROM scaling_activity WHERE env = ? AND server = ? AND part = ? AND kind = 'decision' ORDER BY at DESC LIMIT 1",
		);
		const { agents } = this.agents.view(environment, this.now());
		this.store.step(() => {
			for (const a of agents) {
				if (!a.frame) continue;
				for (const line of linesOf(a.frame)) {
					// A scaler decides every 30 s: the same decision again within its cool-down is the one already kept.
					if (line.kind === 'decision') {
						const last = latest.get(environment, a.server, line.part) as
							{ at: string; json: string } | undefined;
						const kept = last ? (JSON.parse(last.json) as ScalingActivityRow) : null;
						if (
							last &&
							kept?.change === line.row.change &&
							Date.parse(line.row.at) - Date.parse(last.at) < SAME_DECISION_MS
						)
							continue;
					}
					insert.run(environment, a.server, line.row.at, line.kind, line.part, JSON.stringify(line.row));
				}
			}
			db.prepare('DELETE FROM scaling_activity WHERE at < ?').run(
				new Date(this.now() - SCALING_ACTIVITY_DAYS * DAY_MS).toISOString(),
			);
		});
	}

	/** The environment's kept lines, newest first. */
	rows(environment: string): ScalingActivityRow[] {
		const found = ready(this.store.db())
			.prepare('SELECT json FROM scaling_activity WHERE env = ? ORDER BY at DESC LIMIT 1000')
			.all(environment) as { json: string }[];
		return found.flatMap((r) => {
			const parsed = scalingActivityRowSchema.safeParse(JSON.parse(r.json));
			return parsed.success ? [parsed.data] : [];
		});
	}
}
