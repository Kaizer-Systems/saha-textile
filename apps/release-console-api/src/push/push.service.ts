import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import {
	BadRequestException,
	ForbiddenException,
	Injectable,
	type OnModuleDestroy,
	type OnModuleInit,
} from '@nestjs/common';
import { type Alert, type PushMessage } from '@saha-textile/release-console-contracts';

import { pushKind } from './push-kinds.js';
import { type Delivery, type VapidKeys, deliver, vapidKeys } from './web-push.js';
import { type AlertFacts, alertMessage, clearMessage, inQuietHours, levelOf, wants } from './wording.js';
import { type DeviceRow, DevicesStore } from '../devices/devices-store.js';
import { KeySourceService } from '../keys/key-source.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { ConsoleStore } from '../store/console-store.js';

import type { DatabaseSync } from 'node:sqlite';

/** How often the console looks for alerts to push. */
export const TICK_MS = 10_000;
/** A notification's Acknowledge and Snooze buttons work for a day. */
export const ACT_HOURS = 24;
/** A push service keeps an alert for an offline device for a day. */
const TTL_SECONDS = 86_400;
const DAY_MS = 86_400_000;

/** What was pushed to which device: the alert's tag, the version sent (its level and title), and whether cleared. */
const TABLE = `CREATE TABLE IF NOT EXISTS push_sent (
	tag TEXT NOT NULL, device TEXT NOT NULL, version TEXT NOT NULL, cleared INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL,
	PRIMARY KEY (tag, device)
);`;

interface AlertRow {
	id: number;
	rule: string;
	subject: string;
	level: string;
	title: string;
	fired_at: string;
	resolved_at: string | null;
	acknowledged_at: string | null;
	snoozed_until: string | null;
}

/** Safari's push (iPhone, iPad, Mac) must show something for every push, so a clear is a quiet replacement there. */
const mustShow = (endpoint: string): boolean => new URL(endpoint).hostname.endsWith('.push.apple.com');

/**
 * Push alerts on every device (Servers Anywhere brief D5, Q4 A). Every 10 seconds the console reads its alerts and,
 * for each device with push on, sends what is new: one notification per alert (its tag and topic), a repeat that
 * changed its level or words replaces it, and an alert that ends is cleared everywhere. Warnings wait while it is
 * quiet hours; critical always comes through. A device set to critical only, or none, gets only those.
 */
@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
	private timer: ReturnType<typeof setInterval> | null = null;
	private ready: DatabaseSync | null = null;
	private running = false;
	/** Signs the notification buttons' tokens; a restart of the console makes earlier buttons open the app instead. */
	private readonly secret = randomBytes(32);

	constructor(
		private readonly store: ConsoleStore,
		private readonly devices: DevicesStore,
		private readonly keySource: KeySourceService,
		private readonly alerts: LocalAlerts,
	) {}

	onModuleInit(): void {
		this.timer = setInterval(() => void this.tick(), TICK_MS);
		this.timer.unref();
	}

	onModuleDestroy(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	/** The push key pair: `CONSOLE_PUSH_*` from the process (a server's env file) or the console's key file. */
	keys(): VapidKeys | null {
		return vapidKeys((name) => process.env[name] || this.keySource.get(name));
	}

	private db(): DatabaseSync {
		const db = this.store.db();
		if (this.ready !== db) {
			db.exec(TABLE);
			this.ready = db;
		}
		return db;
	}

	/** Where a tap opens: the alert's own page on the console's first repository. */
	private alertUrl(id: number): string {
		const project = this.store.read().projects[0];
		const repo = project?.repositories[0];
		return project && repo ? `/p/${project.id}/r/${repo.id}/alerts?alert=${id}` : '/';
	}

	private alertRows(now: number): AlertFacts[] {
		const rows = this.db()
			.prepare(
				`SELECT id, rule, subject, level, title, fired_at, resolved_at, acknowledged_at, snoozed_until FROM alerts
				 WHERE resolved_at IS NULL OR resolved_at >= ? ORDER BY id`,
			)
			.all(new Date(now - DAY_MS).toISOString()) as unknown as AlertRow[];
		return rows.map((r) => ({
			id: r.id,
			rule: r.rule,
			subject: r.subject,
			level: r.level,
			title: r.title,
			firedAt: r.fired_at,
			resolvedAt: r.resolved_at,
			acknowledgedAt: r.acknowledged_at,
			snoozedUntil: r.snoozed_until,
		}));
	}

	private sent(tag: string, device: string): { version: string; cleared: number } | undefined {
		return this.db()
			.prepare('SELECT version, cleared FROM push_sent WHERE tag = ? AND device = ?')
			.get(tag, device) as { version: string; cleared: number } | undefined;
	}

	private markSent(tag: string, device: string, version: string, now: number): void {
		this.db()
			.prepare(
				`INSERT INTO push_sent (tag, device, version, cleared, at) VALUES (?, ?, ?, 0, ?)
				 ON CONFLICT (tag, device) DO UPDATE SET version = excluded.version, cleared = 0, at = excluded.at`,
			)
			.run(tag, device, version, new Date(now).toISOString());
	}

	private markCleared(tag: string, device: string): void {
		this.db().prepare('UPDATE push_sent SET cleared = 1 WHERE tag = ? AND device = ?').run(tag, device);
	}

	/** Forgets what was pushed to a removed device. */
	forget(device: string): void {
		this.db().prepare('DELETE FROM push_sent WHERE device = ?').run(device);
	}

	/** One push to one device; an address its push service says is gone is dropped, so push shows off for it. */
	private async push(
		keys: VapidKeys,
		d: DeviceRow,
		message: PushMessage,
		urgency: 'normal' | 'high',
	): Promise<Delivery> {
		const push = d.push as NonNullable<DeviceRow['push']>;
		const result = await deliver(keys, push, message, { topic: message.tag, urgency, ttl: TTL_SECONDS });
		if (result === 'gone') this.devices.setPush(d.id, null, d.pushMode);
		return result;
	}

	/** Looks at every alert for every device with push on, and sends what is new. One run at a time. */
	async tick(now = Date.now()): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			const keys = this.keys();
			const devices = this.devices.all().filter((d) => d.push !== null);
			if (!keys || devices.length === 0) return;
			const rows = this.alertRows(now);
			const badge = rows.filter((a) => !a.resolvedAt && !a.acknowledgedAt).length;
			const quiet = inQuietHours(this.devices.quiet(), now);
			const showNames = this.devices.showNames();
			for (const d of devices) {
				for (const a of rows) {
					if ((await this.consider(keys, d, a, { now, quiet, showNames, badge })) === 'gone') break;
				}
			}
			this.db()
				.prepare('DELETE FROM push_sent WHERE at < ?')
				.run(new Date(now - 8 * DAY_MS).toISOString());
		} finally {
			this.running = false;
		}
	}

	/** What one alert needs on one device now: nothing, its notification, or its clearing. */
	private async consider(
		keys: VapidKeys,
		d: DeviceRow,
		a: AlertFacts,
		at: { now: number; quiet: boolean; showNames: boolean; badge: number },
	): Promise<Delivery | null> {
		const tag = `alert-${a.id}`;
		const sent = this.sent(tag, d.id);
		const url = this.alertUrl(a.id);
		if (a.resolvedAt) {
			if (!sent || sent.cleared) return null;
			const endpoint = (d.push as NonNullable<DeviceRow['push']>).endpoint;
			const result = await this.push(
				keys,
				d,
				clearMessage(a, { url, badge: at.badge }, mustShow(endpoint)),
				'normal',
			);
			if (result === 'sent') this.markCleared(tag, d.id);
			return result;
		}
		const level = levelOf(a);
		const version = `${a.level}|${a.title}`;
		const seen = !!a.acknowledgedAt || (!!a.snoozedUntil && Date.parse(a.snoozedUntil) > at.now);
		if (
			!wants(d.pushMode, level) ||
			(d.pushSince !== null && a.firedAt < d.pushSince) ||
			seen ||
			sent?.version === version ||
			(level !== 'critical' && at.quiet)
		)
			return null;
		const message = alertMessage(a, {
			url,
			token: this.actToken(a.id, d.id, at.now),
			badge: at.badge,
			showNames: at.showNames,
		});
		const result = await this.push(keys, d, message, level === 'critical' ? 'high' : 'normal');
		if (result === 'sent') this.markSent(tag, d.id, version, at.now);
		return result;
	}

	/** A one-off push to every device with push on (but those set to none), whatever the hour. */
	private async toAll(message: PushMessage, but: string | null): Promise<number> {
		const keys = this.keys();
		if (!keys) return 0;
		let delivered = 0;
		for (const d of this.devices.all()) {
			if (!d.push || d.id === but || d.pushMode === 'none') continue;
			if ((await this.push(keys, d, message, message.level === 'critical' ? 'high' : 'normal')) === 'sent')
				delivered++;
		}
		return delivered;
	}

	/**
	 * A push that is not an alert (a deploy, a certificate, the weekly list; PushEvents): every device with push on whose
	 * choice takes its level. Answers how many it reached.
	 */
	async broadcast(message: PushMessage): Promise<number> {
		const keys = this.keys();
		if (!keys) return 0;
		let delivered = 0;
		for (const d of this.devices.all()) {
			if (!d.push || !wants(d.pushMode, message.level)) continue;
			if ((await this.push(keys, d, message, message.level === 'critical' ? 'high' : 'normal')) === 'sent')
				delivered++;
		}
		return delivered;
	}

	/** D2.8 "Send a test alert to all devices": every device with push on, set to all or critical only. */
	test(): Promise<number> {
		if (!this.keys())
			throw new BadRequestException('Push has no key pair yet: add CONSOLE_PUSH_* to Infisical /tools.');
		return this.toAll(
			{
				v: 1,
				kind: 'show',
				tag: 'test',
				title: 'Release Console · test',
				body: 'Push alerts reach this device.',
				level: 'info',
				url: '/console/devices',
				actions: ['open'],
				token: null,
				badge: 0,
				quiet: false,
			},
			null,
		);
	}

	/** D2.8 critical: "sign-in from a new device". Every other device hears of it at once. */
	deviceAdded(d: Pick<DeviceRow, 'id'>): Promise<number> {
		return this.toAll(
			{
				v: 1,
				kind: 'show',
				tag: `device-${d.id.slice(0, 20)}`,
				title: `Release Console · ${pushKind('new-device').level}`,
				body: 'A new device was added. If it was not you, remove it now.',
				level: pushKind('new-device').level,
				url: '/console/devices',
				actions: ['open'],
				token: null,
				badge: 0,
				quiet: false,
			},
			d.id,
		);
	}

	/** A token for one alert's buttons on one device: `<alert>.<device>.<expiry>.<signature>`. */
	actToken(alert: number, device: string, now = Date.now()): string {
		const body = `${alert}.${device}.${Math.floor(now / 1000) + ACT_HOURS * 3600}`;
		return `${body}.${createHmac('sha256', this.secret).update(body).digest('base64url')}`;
	}

	/**
	 * A notification's Acknowledge or Snooze 1 h (D5, P14): no device check, and no session, because the token in
	 * that one encrypted push allows only these two acts on that one alert, from a device still listed.
	 */
	act(token: string, action: 'acknowledge' | 'snooze', now = Date.now()): Alert {
		const parts = token.split('.');
		const [alert, device, until, signature] = parts;
		const expected = createHmac('sha256', this.secret).update(parts.slice(0, 3).join('.')).digest();
		const given = Buffer.from(signature ?? '', 'base64url');
		const genuine = parts.length === 4 && given.length === expected.length && timingSafeEqual(given, expected);
		if (!genuine || Number(until) * 1000 < now)
			throw new ForbiddenException('This button has expired. Open the console.');
		const d = this.devices.get(device as string);
		if (!d) throw new ForbiddenException('This device was removed from the console.');
		const id = Number(alert);
		const done = action === 'acknowledge' ? this.alerts.acknowledge(id, now) : this.alerts.snooze(id, 60, now);
		const words = action === 'acknowledge' ? 'acknowledged' : 'snoozed 1 h';
		this.store.audit(
			null,
			`alert-${action === 'acknowledge' ? 'acknowledged' : 'snoozed'}`,
			`${id} · ${done.title} · ${words} from a notification on ${d.name}`,
		);
		this.devices.touch(d.id, `${words} A-${id}`, new Date(now).toISOString());
		return done;
	}
}
