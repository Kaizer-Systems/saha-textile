import { randomBytes } from 'node:crypto';

import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
	type Device,
	type DevicePlatform,
	type PushMode,
	type PushSubscriptionJson,
	type QuietHours,
	devicePlatformSchema,
	pushModeSchema,
	pushSubscriptionSchema,
	quietHoursSchema,
} from '@saha-textile/release-console-contracts';

import { z } from 'zod';

import { ConsoleStore, noteRemoved } from '../store/console-store.js';

import type { DatabaseSync } from 'node:sqlite';

/**
 * The devices' own tables in the console database, made on first use (they sit beside the numbered migrations,
 * which other parts of the console own). A device row holds the passkey's public half and counter, never a secret
 * of the device; its push address and keys (only good for encrypting to that device) when push is on.
 */
const TABLES = `
CREATE TABLE IF NOT EXISTS devices (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	proof TEXT NOT NULL,
	platform TEXT NOT NULL,
	credential_id TEXT UNIQUE,
	public_key TEXT,
	alg INTEGER,
	sign_count INTEGER NOT NULL DEFAULT 0,
	transports TEXT NOT NULL DEFAULT '[]',
	push TEXT,
	push_mode TEXT NOT NULL DEFAULT 'all',
	push_since TEXT,
	created_at TEXT NOT NULL,
	last_used_at TEXT,
	last_what TEXT,
	last_sign_in TEXT,
	rp_id TEXT,
	account_id TEXT
);
CREATE TABLE IF NOT EXISTS device_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`;

/** A device as the console keeps it. */
export interface DeviceRow {
	id: string;
	name: string;
	proof: string;
	platform: DevicePlatform;
	credentialId: string | null;
	publicKey: string | null;
	alg: number | null;
	signCount: number;
	transports: string[];
	push: PushSubscriptionJson | null;
	pushMode: PushMode;
	/** When push was turned on: alerts raised before then are not sent to it. */
	pushSince: string | null;
	createdAt: string;
	lastUsedAt: string | null;
	lastWhat: string | null;
	lastSignIn: string | null;
	/**
	 * The address its passkey belongs to (`localhost`, `console.sahatextile.com`): a passkey works only on the page
	 * address it was made at. Null for a device without a passkey, and for one added before this was kept (the
	 * console's own page address then).
	 */
	rpId: string | null;
	/** Whose device it is: its passkey signs that person in, and approves that person's changes only. */
	account: string;
}

interface RawRow {
	id: string;
	name: string;
	proof: string;
	platform: string;
	credential_id: string | null;
	public_key: string | null;
	alg: number | null;
	sign_count: number;
	transports: string;
	push: string | null;
	push_mode: string;
	push_since: string | null;
	created_at: string;
	last_used_at: string | null;
	last_what: string | null;
	last_sign_in: string | null;
	rp_id: string | null;
	account_id: string;
}

/** A stored value read back strictly: a damaged one counts as absent rather than failing the screen. */
function parsed<T>(schema: z.ZodType<T>, text: string | null): T | null {
	if (text === null) return null;
	try {
		const result = schema.safeParse(JSON.parse(text));
		return result.success ? result.data : null;
	} catch {
		return null;
	}
}

function fromRaw(r: RawRow): DeviceRow {
	return {
		id: r.id,
		name: r.name,
		proof: r.proof,
		platform: devicePlatformSchema.catch('other').parse(r.platform),
		credentialId: r.credential_id,
		publicKey: r.public_key,
		alg: r.alg,
		signCount: r.sign_count,
		transports: parsed(z.array(z.string()), r.transports) ?? [],
		push: parsed(pushSubscriptionSchema, r.push),
		pushMode: pushModeSchema.catch('all').parse(r.push_mode),
		pushSince: r.push_since,
		createdAt: r.created_at,
		lastUsedAt: r.last_used_at,
		lastWhat: r.last_what,
		lastSignIn: r.last_sign_in,
		rpId: r.rp_id,
		account: r.account_id,
	};
}

/** The default quiet hours (D2.8): 23:00 to 07:00 in Kolkata, the business's own time. */
export const DEFAULT_QUIET: QuietHours = { from: '23:00', to: '07:00', timeZone: 'Asia/Kolkata' };

/** Makes the tables, and brings ones from an older console up to date. */
function make(db: DatabaseSync): void {
	db.exec(TABLES);
	// A table made before the passkey's address was kept, or before accounts, gains the column.
	const columns = db.prepare('PRAGMA table_info(devices)').all() as { name: string }[];
	for (const added of ['rp_id', 'account_id'])
		if (!columns.some((c) => c.name === added)) db.exec(`ALTER TABLE devices ADD COLUMN ${added} TEXT`);
	// The devices from before accounts are the first account's, whose PIN was the console's (console-store.ts).
	db.exec(
		'UPDATE devices SET account_id = (SELECT id FROM accounts ORDER BY created_at, rowid LIMIT 1) WHERE account_id IS NULL',
	);
}

@Injectable()
export class DevicesStore implements OnModuleInit {
	constructor(private readonly store: ConsoleStore) {}

	/**
	 * Brings the tables up when the console starts, so a copy of this console (Move the console) always has the same
	 * columns as the console that brings it in.
	 */
	onModuleInit(): void {
		this.db();
	}

	private db(): DatabaseSync {
		return this.store.tables('devices', make);
	}

	all(): DeviceRow[] {
		return (this.db().prepare('SELECT * FROM devices ORDER BY created_at').all() as unknown as RawRow[]).map(
			fromRaw,
		);
	}

	get(id: string): DeviceRow | null {
		const r = this.db().prepare('SELECT * FROM devices WHERE id = ?').get(id) as RawRow | undefined;
		return r ? fromRaw(r) : null;
	}

	/** One person's devices. */
	of(account: string): DeviceRow[] {
		return this.all().filter((d) => d.account === account);
	}

	byCredential(credentialId: string): DeviceRow | null {
		const r = this.db().prepare('SELECT * FROM devices WHERE credential_id = ?').get(credentialId) as
			RawRow | undefined;
		return r ? fromRaw(r) : null;
	}

	insert(d: Omit<DeviceRow, 'id' | 'push' | 'pushMode' | 'pushSince' | 'lastWhat' | 'lastSignIn'>): DeviceRow {
		const id = randomBytes(16).toString('base64url');
		this.db()
			.prepare(
				`INSERT INTO devices (id, name, proof, platform, credential_id, public_key, alg, sign_count, transports, created_at, last_used_at, rp_id, account_id)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				d.name,
				d.proof,
				d.platform,
				d.credentialId,
				d.publicKey,
				d.alg,
				d.signCount,
				JSON.stringify(d.transports),
				d.createdAt,
				d.lastUsedAt,
				d.rpId,
				d.account,
			);
		return this.get(id) as DeviceRow;
	}

	remove(id: string): void {
		const db = this.db();
		this.store.step(() => {
			db.prepare('DELETE FROM devices WHERE id = ?').run(id);
			noteRemoved(db, id);
		});
	}

	/** Marks a device used: when, and what it did (null for a plain sign-in). */
	touch(id: string, what: string | null, at = new Date().toISOString()): void {
		this.db().prepare('UPDATE devices SET last_used_at = ?, last_what = ? WHERE id = ?').run(at, what, id);
	}

	signedIn(id: string, signCount: number, at = new Date().toISOString()): void {
		this.db()
			.prepare(
				'UPDATE devices SET sign_count = ?, last_sign_in = ?, last_used_at = ?, last_what = NULL WHERE id = ?',
			)
			.run(signCount, at, at, id);
	}

	counted(id: string, signCount: number): void {
		this.db().prepare('UPDATE devices SET sign_count = ? WHERE id = ?').run(signCount, id);
	}

	setPush(id: string, push: PushSubscriptionJson | null, mode: PushMode, at = new Date().toISOString()): void {
		this.db()
			.prepare('UPDATE devices SET push = ?, push_mode = ?, push_since = ? WHERE id = ?')
			.run(push ? JSON.stringify(push) : null, mode, push ? at : null, id);
	}

	setPushMode(id: string, mode: PushMode): void {
		this.db().prepare('UPDATE devices SET push_mode = ? WHERE id = ?').run(mode, id);
	}

	/** One setting of the devices and push screen, or null. */
	setting(key: string): string | null {
		const r = this.db().prepare('SELECT value FROM device_settings WHERE key = ?').get(key) as
			{ value: string } | undefined;
		return r ? r.value : null;
	}

	setSetting(key: string, value: string): void {
		this.db()
			.prepare(
				'INSERT INTO device_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
			)
			.run(key, value);
	}

	quiet(): QuietHours {
		return parsed(quietHoursSchema, this.setting('quiet-hours')) ?? DEFAULT_QUIET;
	}

	setQuiet(q: QuietHours): void {
		this.setSetting('quiet-hours', JSON.stringify(q));
	}

	showNames(): boolean {
		return this.setting('show-names') === 'true';
	}

	setShowNames(on: boolean): void {
		this.setSetting('show-names', String(on));
	}

	/** As the Devices and alerts table lists it, for the device asking. */
	static view(d: DeviceRow, current: string | null): Device {
		return {
			id: d.id,
			name: d.name,
			proof: d.proof,
			platform: d.platform,
			passkey: d.credentialId !== null,
			push: { on: d.push !== null, mode: d.pushMode },
			createdAt: d.createdAt,
			lastUsedAt: d.lastUsedAt,
			lastWhat: d.lastWhat,
			current: d.id === current,
		};
	}
}
