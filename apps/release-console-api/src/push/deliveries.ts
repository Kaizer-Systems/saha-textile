import { type AlertDelivery } from '@saha-textile/release-console-contracts';

import { ConsoleStore } from '../store/console-store.js';

import type { DatabaseSync } from 'node:sqlite';

/**
 * Each alert's deliveries, per device (brief D2.6, P8: "pushed to iPhone, MacBook, Windows PC", "acknowledged on iPhone
 * · Face ID"): when it was pushed there, when its notification was cleared, and when and how it was acknowledged
 * there. A device is named as it was listed then, so a removed device stays named in the timelines. Rows go with
 * their alert (kept 7 days after it ends).
 */
const TABLE = `CREATE TABLE IF NOT EXISTS push_deliveries (
	alert INTEGER NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL,
	sent_at TEXT, cleared_at TEXT, acknowledged_at TEXT, method TEXT,
	PRIMARY KEY (alert, device)
);`;

interface Row {
	alert: number;
	name: string;
	sent_at: string | null;
	cleared_at: string | null;
	acknowledged_at: string | null;
	method: string | null;
}

/** A device as a delivery names it. */
export interface Told {
	id: string;
	name: string;
}

/** What the push service and the Acknowledge buttons record, and what the alerts' timelines read. */
export class Deliveries {
	private ready: DatabaseSync | null = null;

	constructor(private readonly store: ConsoleStore) {}

	private db(): DatabaseSync {
		const db = this.store.db();
		if (this.ready !== db) {
			db.exec(TABLE);
			this.ready = db;
		}
		return db;
	}

	private row(alert: number, d: Told): void {
		this.db()
			.prepare(
				`INSERT INTO push_deliveries (alert, device, name) VALUES (?, ?, ?)
				 ON CONFLICT (alert, device) DO UPDATE SET name = excluded.name`,
			)
			.run(alert, d.id, d.name);
	}

	/** Pushed to a device: the first time counts (a repeat that changed its words replaces the notification). */
	sent(alert: number, d: Told, at: string): void {
		this.row(alert, d);
		this.db()
			.prepare('UPDATE push_deliveries SET sent_at = COALESCE(sent_at, ?) WHERE alert = ? AND device = ?')
			.run(at, alert, d.id);
	}

	/** Its notification removed from that device when the alert ended. */
	cleared(alert: number, d: Told, at: string): void {
		this.row(alert, d);
		this.db()
			.prepare('UPDATE push_deliveries SET cleared_at = ? WHERE alert = ? AND device = ?')
			.run(at, alert, d.id);
	}

	/**
	 * Acknowledged on a device: from a notification's button ("notification"), or in the console, where no device check
	 * runs, so no method is named (null). The first acknowledgement counts.
	 */
	acknowledged(alert: number, d: Told, method: string | null, at: string): void {
		this.row(alert, d);
		this.db()
			.prepare(
				`UPDATE push_deliveries SET acknowledged_at = COALESCE(acknowledged_at, ?),
				 method = CASE WHEN acknowledged_at IS NULL THEN ? ELSE method END WHERE alert = ? AND device = ?`,
			)
			.run(at, method, alert, d.id);
	}

	/** The deliveries of these alerts, each list in the order the devices were told; rows of gone alerts are dropped. */
	of(alerts: readonly number[]): Map<number, AlertDelivery[]> {
		const db = this.db();
		db.exec('DELETE FROM push_deliveries WHERE alert NOT IN (SELECT id FROM alerts)');
		const out = new Map<number, AlertDelivery[]>();
		if (alerts.length === 0) return out;
		const rows = db
			.prepare(
				`SELECT alert, name, sent_at, cleared_at, acknowledged_at, method FROM push_deliveries
				 WHERE alert IN (${alerts.map(() => '?').join(', ')})
				 ORDER BY COALESCE(sent_at, acknowledged_at), name`,
			)
			.all(...alerts) as unknown as Row[];
		for (const r of rows)
			out.set(r.alert, [
				...(out.get(r.alert) ?? []),
				{
					device: r.name,
					sentAt: r.sent_at,
					clearedAt: r.cleared_at,
					acknowledgedAt: r.acknowledged_at,
					method: r.method,
				},
			]);
		return out;
	}
}
