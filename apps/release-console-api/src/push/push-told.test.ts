import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { Deliveries } from './deliveries.js';
import { PushService } from './push.service.js';
import { makeVapidKeys } from './web-push.js';
import { DevicesStore } from '../devices/devices-store.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { ConsoleStore } from '../store/console-store.js';

import type { KeySourceService } from '../keys/key-source.js';
import type { PushMode } from '@saha-textile/release-console-contracts';

const VAPID = makeVapidKeys();
const KEYS: Record<string, string> = {
	CONSOLE_PUSH_PUBLIC_KEY: VAPID.publicKey,
	CONSOLE_PUSH_PRIVATE_KEY: VAPID.privateKey,
	CONSOLE_PUSH_SUBJECT: 'mailto:owner@sahatextile.com',
};
/** Noon and midnight in Kolkata: outside, then inside the default quiet hours. */
const NOON = Date.parse('2026-12-06T06:30:00Z');
const NIGHT = Date.parse('2026-12-06T18:30:00Z');

function setUp() {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-told-'));
	const store = new ConsoleStore();
	const devices = new DevicesStore(store);
	const alerts = new LocalAlerts(store);
	const keys = { get: vi.fn((name: string) => KEYS[name] ?? null) };
	const push = new PushService(store, devices, keys as unknown as KeySourceService, alerts, {
		total: vi.fn(async () => 0),
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(null, { status: 201 })),
	);
	let n = 0;
	const add = (name: string, mode: PushMode, since = '2026-12-01T00:00:00.000Z') => {
		const row = devices.insert({
			name,
			proof: 'Fingerprint · passkey',
			platform: 'android',
			credentialId: null,
			publicKey: null,
			alg: null,
			signCount: 0,
			transports: [],
			createdAt: since,
			lastUsedAt: null,
			rpId: null,
			account: 'asha',
		});
		const k = createECDH('prime256v1');
		k.generateKeys();
		devices.setPush(
			row.id,
			{
				endpoint: `https://fcm.googleapis.com/fcm/send/${(n += 1)}`,
				expirationTime: null,
				keys: { p256dh: k.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
			},
			mode,
			since,
		);
		return row.id;
	};
	const raise = (level: 'amber' | 'red', rule = 'container-memory', title = 'Memory near limit') =>
		Number(
			store
				.db()
				.prepare('INSERT INTO alerts (rule, subject, level, title, detail, fired_at) VALUES (?, ?, ?, ?, ?, ?)')
				.run(
					rule,
					'production/app-1/saha-textile-production-worker-1',
					level,
					title,
					'',
					'2026-12-06T06:00:00.000Z',
				).lastInsertRowid,
		);
	const told = (id: number) =>
		(alerts.view().firing.find((a) => a.id === id)?.deliveries ?? []).map((d) => [
			d.device,
			d.sentAt !== null,
			d.held,
		]);
	return { store, devices, alerts, push, add, raise, told };
}

afterEach(() => {
	vi.unstubAllGlobals();
	delete process.env['CONSOLE_DATA_DIR'];
});

describe('Told: what happened on each device (round-7 brief G-06, G-P2)', () => {
	it('records a device set to critical only, and one whose warning waits for quiet hours, until it is told', async () => {
		const t = setUp();
		t.add('iPhone 16 Pro', 'all');
		t.add('Windows PC', 'critical');
		t.add('Ubuntu desktop', 'none');
		const warning = t.raise('amber');
		const critical = t.raise('red', 'container-restarting', 'worker is restarting');
		await t.push.tick(NIGHT);
		// Ordered as told: devices told first, then the ones held.
		expect(t.told(warning)).toEqual([
			['Windows PC', false, 'critical-only'],
			['iPhone 16 Pro', false, 'quiet-hours'],
		]);
		// Critical comes through everywhere it is wanted, quiet hours or not.
		expect(t.told(critical)).toEqual([
			['Windows PC', true, null],
			['iPhone 16 Pro', true, null],
		]);
		// Looked at again: nothing changes, nothing is written again.
		await t.push.tick(NIGHT + 10_000);
		expect(t.told(warning)).toHaveLength(2);
		// Quiet hours end: the warning goes out, and the device no longer waits.
		await t.push.tick(NOON + 86_400_000);
		expect(t.told(warning)).toEqual([
			['iPhone 16 Pro', true, null],
			['Windows PC', false, 'critical-only'],
		]);
	});

	it('says nothing for an alert seen already, one told before, or one raised before push was on', async () => {
		const t = setUp();
		const phone = t.add('Pixel 9', 'critical');
		const later = t.add('MacBook Pro', 'critical', '2026-12-06T07:00:00.000Z');
		const seen = t.raise('amber');
		t.alerts.acknowledge(seen, NOON);
		const before = t.raise('amber');
		await t.push.tick(NOON);
		expect(t.told(seen)).toEqual([]);
		expect(t.told(before).map((d) => d[0])).toEqual(['Pixel 9']);
		// An old device row with no "push since" is held like any other.
		t.store.db().prepare('UPDATE devices SET push_since = NULL WHERE id = ?').run(later);
		const fresh = t.raise('amber', 'container-memory', 'Memory near limit again');
		await t.push.tick(NOON + 10_000);
		expect(t.told(fresh)).toEqual([
			['MacBook Pro', false, 'critical-only'],
			['Pixel 9', false, 'critical-only'],
		]);
		expect(phone).toBeTruthy();
		// Told once at night as critical, then turned amber: not held, it was told.
		const t2 = setUp();
		t2.add('iPhone 16 Pro', 'all');
		const flip = t2.raise('red');
		await t2.push.tick(NIGHT);
		t2.store.db().prepare("UPDATE alerts SET level = 'amber' WHERE id = ?").run(flip);
		await t2.push.tick(NIGHT + 10_000);
		expect(t2.told(flip)).toEqual([['iPhone 16 Pro', true, null]]);
	});

	it('no longer holds a device switched to no push, and keeps nothing in memory per alert (review R7 L3)', async () => {
		const t = setUp();
		const pc = t.add('Windows PC', 'critical');
		const warning = t.raise('amber');
		await t.push.tick(NOON);
		expect(t.told(warning)).toEqual([['Windows PC', false, 'critical-only']]);
		// Its push switched to none: it was never told, and is not held for a reason that no longer applies.
		t.devices.setPushMode(pc, 'none');
		await t.push.tick(NOON + 10_000);
		expect(t.told(warning)).toEqual([['Windows PC', false, null]]);
		// Set to critical again: held again, written again.
		t.devices.setPushMode(pc, 'critical');
		await t.push.tick(NOON + 20_000);
		expect(t.told(warning)).toEqual([['Windows PC', false, 'critical-only']]);
		// The store keeps no per-alert memory of its own: the database is the only record.
		expect(Object.values(new Deliveries(t.store)).some((v) => v instanceof Map)).toBe(false);
	});

	it('adds the held column to a table made before it', () => {
		process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-told-old-'));
		const store = new ConsoleStore();
		new LocalAlerts(store);
		store
			.db()
			.exec(
				'CREATE TABLE push_deliveries (alert INTEGER NOT NULL, device TEXT NOT NULL, name TEXT NOT NULL, sent_at TEXT, cleared_at TEXT, acknowledged_at TEXT, method TEXT, PRIMARY KEY (alert, device))',
			);
		const id = Number(
			store
				.db()
				.prepare('INSERT INTO alerts (rule, subject, level, title, detail, fired_at) VALUES (?, ?, ?, ?, ?, ?)')
				.run('disk', 'mac', 'amber', 'Disk', '', '2026-12-06T06:00:00.000Z').lastInsertRowid,
		);
		const deliveries = new Deliveries(store);
		deliveries.held(id, { id: 'd1', name: 'Windows PC' }, 'critical-only');
		expect(deliveries.of([id]).get(id)).toEqual([
			{
				device: 'Windows PC',
				sentAt: null,
				clearedAt: null,
				acknowledgedAt: null,
				method: null,
				held: 'critical-only',
			},
		]);
		// A second store on the same table finds the column there already.
		expect(new Deliveries(store).of([id]).get(id)?.[0]?.held).toBe('critical-only');
	});
});
