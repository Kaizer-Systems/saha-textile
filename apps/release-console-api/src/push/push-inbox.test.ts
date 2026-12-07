import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { INBOX_MAX, PushInboxController, inboxOf } from './push-inbox.controller.js';
import { ConsoleStore } from '../store/console-store.js';

const now = Date.parse('2026-12-07T10:00:00.000Z');
const TABLE = `CREATE TABLE push_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
	url TEXT NOT NULL, at TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0);`;
const add = (db: DatabaseSync, id: string, kind: string, title: string, at: number) =>
	db
		.prepare('INSERT INTO push_events (id, kind, title, body, url, at) VALUES (?, ?, ?, ?, ?, ?)')
		.run(id, kind, title, `${kind} body.`, '/p/p1/r/r1/deploy', new Date(at).toISOString());

describe('the inbox of news that is not an alert (P7)', () => {
	it('lists the week’s info events newest first, with where and what, and none before the events ran', () => {
		const db = new DatabaseSync(':memory:');
		expect(inboxOf(db, now)).toEqual({ items: [] });
		db.exec(TABLE);
		add(db, 'deploy-1-finished', 'deploy-finished', 'Staging · info', now - 3_600_000);
		add(db, 'deploy-2-waiting', 'deploy-waiting', 'Production · info', now - 60_000);
		add(db, 'deploy-3-failed', 'deploy-failed', 'Production · critical', now - 1000);
		add(db, 'weekly-old', 'accepted-warnings', 'Layouts · info', now - 8 * 86_400_000);
		const items = inboxOf(db, now).items;
		expect(items.map((i) => [i.where, i.what])).toEqual([
			['Production', 'deploy waiting for approval'],
			['Staging', 'deploy finished'],
		]);
		expect(items[1]).toMatchObject({
			id: 'deploy-1-finished',
			body: 'deploy-finished body.',
			url: '/p/p1/r/r1/deploy',
		});
		for (let i = 0; i < INBOX_MAX + 3; i++) add(db, `d-${i}`, 'rollback-done', 'Staging · info', now - i * 1000);
		expect(inboxOf(db, now).items).toHaveLength(INBOX_MAX);
	});

	it('answers from the console’s own store', async () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-inbox-'));
		await expect(new PushInboxController(new ConsoleStore()).inbox()).resolves.toEqual({ items: [] });
	});
});
