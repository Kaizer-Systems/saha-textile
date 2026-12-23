import { Controller, Get } from '@nestjs/common';
import { type PushInbox, pushInboxSchema } from '@saha-textile/release-console-contracts';

import { PUSH_KINDS } from './push-kinds.js';
import { ConsoleStore } from '../store/console-store.js';

import type { DatabaseSync } from 'node:sqlite';

/** How far back the inbox reaches, and how many items it lists at most. */
export const INBOX_DAYS = 7;
export const INBOX_MAX = 20;
const INFO = PUSH_KINDS.filter((k) => k.level === 'info');

/**
 * The news that is not an alert, newest first (phone P7's INFO rows): the info events the console keeps so each is
 * pushed once (push-events.ts's table: deploy finished or waiting, rollback done, the weekly accepted warnings, a
 * layout's allowances removed), from the last 7 days. None before the events have first run.
 */
export function inboxOf(db: DatabaseSync, now: number): PushInbox {
	const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'push_events'").get();
	if (!table) return { items: [] };
	const rows = db
		.prepare(
			`SELECT id, kind, title, body, url, at FROM push_events WHERE at >= ? AND kind IN (${INFO.map(() => '?').join(', ')})
			 ORDER BY at DESC, id LIMIT ?`,
		)
		.all(new Date(now - INBOX_DAYS * 86_400_000).toISOString(), ...INFO.map((k) => k.id), INBOX_MAX) as {
		id: string;
		kind: string;
		title: string;
		body: string;
		url: string;
		at: string;
	}[];
	return pushInboxSchema.parse({
		items: rows.map((r) => ({
			id: r.id,
			kind: r.kind,
			// A kept event's title is "<where> · <level>".
			where: r.title.split(' · ')[0],
			what: (INFO.find((k) => k.id === r.kind) as (typeof INFO)[number]).words,
			body: r.body,
			url: r.url,
			at: r.at,
		})),
	});
}

/** Phone P7's inbox: the console's news beside its alerts. */
@Controller('api/push')
export class PushInboxController {
	constructor(private readonly store: ConsoleStore) {}

	@Get('inbox')
	inbox(): Promise<PushInbox> {
		return Promise.resolve(inboxOf(this.store.db(), Date.now()));
	}
}
