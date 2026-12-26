import { type ECDH, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PushController } from './push.controller.js';
import { ACT_HOURS, PushService, TICK_MS, topicOf } from './push.service.js';
import { makeVapidKeys } from './web-push.js';
import { type DeviceRow, DevicesStore } from '../devices/devices-store.js';
import { LockService } from '../lock/lock.service.js';
import { LocalAlerts } from '../local/local-alerts.js';
import { SAHA_TEXTILE } from '../projects/saha-textile.fixture.js';
import { ConsoleStore } from '../store/console-store.js';

import type { KeySourceService } from '../keys/key-source.js';
import type { PushMessage, PushMode } from '@saha-textile/release-console-contracts';

const VAPID = makeVapidKeys();
const KEYS: Record<string, string> = {
	CONSOLE_PUSH_PUBLIC_KEY: VAPID.publicKey,
	CONSOLE_PUSH_PRIVATE_KEY: VAPID.privateKey,
	CONSOLE_PUSH_SUBJECT: 'mailto:owner@sahatextile.com',
};
/** Noon in Kolkata: outside the default quiet hours. */
const NOON = Date.parse('2026-12-06T06:30:00Z');
/** Midnight in Kolkata: inside them. */
const NIGHT = Date.parse('2026-12-06T18:30:00Z');

/** A browser's side of push: its key pair and auth secret, and the messages its push service received. */
interface Phone {
	id: string;
	keys: ECDH;
	auth: Buffer;
}

/** RFC 8291 from the receiving side: what the device's browser does with each push. */
function decrypt(body: Uint8Array, phone: Phone): PushMessage {
	const b = Buffer.from(body);
	const salt = b.subarray(0, 16);
	const theirs = b.subarray(21, 21 + (b[20] as number));
	const sealed = b.subarray(21 + (b[20] as number));
	const ikm = Buffer.from(
		hkdfSync(
			'sha256',
			phone.keys.computeSecret(theirs),
			phone.auth,
			Buffer.concat([Buffer.from('WebPush: info\0'), phone.keys.getPublicKey(), theirs]),
			32,
		),
	);
	const key = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
	const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
	const d = createDecipheriv('aes-128-gcm', key, nonce);
	d.setAuthTag(sealed.subarray(-16));
	const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
	return JSON.parse(plain.subarray(0, -1).toString()) as PushMessage;
}

function setUp(keys: Record<string, string> | null = KEYS) {
	// Each set-up gets its own database, so two in one test never share devices or alerts.
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-push-'));
	const store = new ConsoleStore();
	const devices = new DevicesStore(store);
	const alerts = new LocalAlerts(store);
	const keySource = { get: vi.fn((name: string) => keys?.[name] ?? null) };
	// The page's own count for the app icon (AttentionService.total): seven things need the owner here.
	const attention = { total: vi.fn(async () => 7) };
	const push = new PushService(store, devices, keySource as unknown as KeySourceService, alerts, attention);
	const sent: { url: string; init: RequestInit }[] = [];
	let status = 201;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			sent.push({ url, init });
			return new Response(null, { status });
		}),
	);
	const phones = new Map<string, Phone>();
	const addPhone = (
		mode: PushMode = 'all',
		endpoint = 'https://fcm.googleapis.com/fcm/send/',
		since = '2026-12-01T00:00:00.000Z',
	) => {
		const row = devices.insert({
			name: `Phone ${phones.size + 1}`,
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
		const phone = { id: row.id, keys: k, auth: randomBytes(16) };
		phones.set(row.id, phone);
		devices.setPush(
			row.id,
			{
				endpoint: endpoint + row.id,
				expirationTime: null,
				keys: { p256dh: k.getPublicKey().toString('base64url'), auth: phone.auth.toString('base64url') },
			},
			mode,
			since,
		);
		return phone;
	};
	const raise = (over: { level?: string; rule?: string; subject?: string; title?: string; firedAt?: string } = {}) =>
		Number(
			store
				.db()
				.prepare('INSERT INTO alerts (rule, subject, level, title, detail, fired_at) VALUES (?, ?, ?, ?, ?, ?)')
				.run(
					over.rule ?? 'container-memory',
					over.subject ?? 'production/app-1/saha-textile-production-worker-1',
					over.level ?? 'amber',
					over.title ?? 'Memory near limit',
					'',
					over.firedAt ?? '2026-12-06T06:00:00.000Z',
				).lastInsertRowid,
		);
	/** What each push said, read the way the device reads it. */
	const said = () =>
		sent.map((s) => {
			const phone = [...phones.values()].find((p) => s.url.endsWith(p.id)) as Phone;
			return {
				to: phone.id,
				...decrypt(s.init.body as Uint8Array, phone),
				headers: s.init.headers as Record<string, string>,
			};
		});
	return {
		store,
		devices,
		alerts,
		attention,
		push,
		sent,
		said,
		addPhone,
		raise,
		answer: (s: number) => {
			status = s;
		},
	};
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	delete process.env['CONSOLE_DATA_DIR'];
	for (const name of Object.keys(KEYS)) delete process.env[name];
});

describe('pushing alerts (D5)', () => {
	it('sends one notification per alert, generic, with its buttons, and only once', async () => {
		const t = setUp();
		const phone = t.addPhone();
		const id = t.raise();
		await t.push.tick(NOON);
		await t.push.tick(NOON + 10_000);
		expect(t.said()).toEqual([
			expect.objectContaining({
				to: phone.id,
				kind: 'show',
				tag: `alert-${id}`,
				title: 'Production · warning',
				body: 'A container is near its memory limit.',
				actions: ['acknowledge', 'open', 'snooze'],
				url: '/',
				badge: 7,
				headers: expect.objectContaining({ Topic: topicOf(`alert-${id}`), Urgency: 'normal', TTL: '86400' }),
			}),
		]);
		// The Topic goes to the push service unencrypted: a hash, 32 base64url characters at most (RFC 8030).
		expect(t.said()[0]?.headers['Topic']).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
	});

	it('replaces the notification when a repeat changes it, and clears it everywhere when it ends', async () => {
		const t = setUp();
		t.store.update((f) => ({
			...f,
			projects: [{ ...SAHA_TEXTILE, keys: [], sshEmails: [], createdAt: '2026-12-01T00:00:00.000Z' }],
		}));
		t.addPhone();
		const apple = t.addPhone('all', 'https://web.push.apple.com/');
		const id = t.raise();
		await t.push.tick(NOON);
		t.store.db().prepare("UPDATE alerts SET level = 'red', title = 'Memory full' WHERE id = ?").run(id);
		await t.push.tick(NOON + 10_000);
		t.store.db().prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(new Date(NOON).toISOString(), id);
		await t.push.tick(NOON + 20_000);
		await t.push.tick(NOON + 30_000);
		const messages = t.said();
		expect(messages.map((m) => [m.kind, m.title, m.quiet])).toEqual([
			['show', 'Production · warning', false],
			['show', 'Production · warning', false],
			['show', 'Production · critical', false],
			['show', 'Production · critical', false],
			['clear', 'Production · resolved', false],
			['clear', 'Production · resolved', true],
		]);
		expect(messages[0]?.url).toBe(`/p/saha-textile/r/saha-textile/alerts?alert=${id}`);
		expect(messages[2]?.headers.Urgency).toBe('high');
		expect(messages.at(-1)?.to).toBe(apple.id);
	});

	it('tries a clear again until its push service takes it', async () => {
		const t = setUp();
		t.addPhone();
		const id = t.raise();
		await t.push.tick(NOON);
		t.store.db().prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(new Date(NOON).toISOString(), id);
		t.answer(503);
		await t.push.tick(NOON + 10_000);
		t.answer(201);
		await t.push.tick(NOON + 20_000);
		await t.push.tick(NOON + 30_000);
		expect(t.said().map((m) => m.kind)).toEqual(['show', 'clear', 'clear']);
	});

	it('keeps to each device’s choice: critical only, or none', async () => {
		const t = setUp();
		const critical = t.addPhone('critical');
		t.addPhone('none');
		t.raise();
		const red = t.raise({ level: 'red', rule: 'container-restarting', subject: 'staging/web-1' });
		await t.push.tick(NOON);
		expect(t.said().map((m) => [m.to, m.tag, m.title])).toEqual([
			[critical.id, `alert-${red}`, 'Staging · critical'],
		]);
	});

	it('holds warnings through quiet hours and sends them after; critical always comes through', async () => {
		const t = setUp();
		t.addPhone();
		const amber = t.raise();
		const red = t.raise({ level: 'red' });
		await t.push.tick(NIGHT);
		expect(t.said().map((m) => m.tag)).toEqual([`alert-${red}`]);
		await t.push.tick(NOON + 86_400_000);
		expect(t.said().map((m) => m.tag)).toEqual([`alert-${red}`, `alert-${amber}`]);
	});

	it('leaves out alerts raised before push was on, seen ones and snoozed ones until the snooze ends', async () => {
		const t = setUp();
		t.addPhone('all', 'https://fcm.googleapis.com/fcm/send/', '2026-12-06T06:10:00.000Z');
		t.raise();
		const seen = t.raise({ firedAt: '2026-12-06T06:20:00.000Z' });
		const snoozed = t.raise({ firedAt: '2026-12-06T06:20:00.000Z' });
		t.alerts.acknowledge(seen, NOON);
		t.alerts.snooze(snoozed, 60, NOON);
		await t.push.tick(NOON);
		expect(t.sent).toEqual([]);
		await t.push.tick(NOON + 61 * 60_000);
		expect(t.said().map((m) => [m.tag, m.badge])).toEqual([[`alert-${snoozed}`, 7]]);
	});

	it('drops an address its push service says is gone, and tries again after a failure', async () => {
		const t = setUp();
		const phone = t.addPhone();
		t.raise();
		t.raise();
		t.answer(500);
		await t.push.tick(NOON);
		expect(t.sent).toHaveLength(2);
		t.answer(410);
		await t.push.tick(NOON + 10_000);
		expect(t.sent).toHaveLength(3);
		expect(t.devices.get(phone.id)?.push).toBeNull();
		await t.push.tick(NOON + 20_000);
		expect(t.sent).toHaveLength(3);
	});

	it('does nothing without its key pair or a device with push, runs one tick at a time, and forgets old records', async () => {
		const none = setUp(null);
		none.addPhone();
		none.raise();
		await none.push.tick(NOON);
		expect(none.sent).toEqual([]);
		const t = setUp();
		t.raise();
		await t.push.tick(NOON);
		const phone = t.addPhone();
		await Promise.all([t.push.tick(NOON), t.push.tick(NOON)]);
		expect(t.sent).toHaveLength(1);
		await t.push.tick(NOON + 9 * 86_400_000);
		const left = t.store.db().prepare('SELECT COUNT(*) AS n FROM push_sent').get() as { n: number };
		expect(left.n).toBe(0);
		t.push.forget(phone.id);
	});

	it('reads its key pair from the process first, then the key file', () => {
		const t = setUp(null);
		expect(t.push.keys()).toBeNull();
		Object.assign(process.env, KEYS);
		expect(t.push.keys()?.publicKey).toBe(VAPID.publicKey);
	});

	it('looks every 10 seconds once started, and stops', async () => {
		vi.useFakeTimers();
		const t = setUp();
		const tick = vi.spyOn(t.push, 'tick').mockResolvedValue();
		t.push.onModuleDestroy();
		t.push.onModuleInit();
		vi.advanceTimersByTime(TICK_MS);
		expect(tick).toHaveBeenCalledTimes(1);
		t.push.onModuleDestroy();
		vi.advanceTimersByTime(TICK_MS);
		expect(tick).toHaveBeenCalledTimes(1);
	});
});

describe('one-off pushes', () => {
	it('sends a test alert to every device with push on, and refuses without a key pair', async () => {
		const t = setUp();
		t.addPhone();
		t.addPhone('critical');
		t.addPhone('none');
		expect(await t.push.test()).toBe(2);
		expect(t.said()[0]).toMatchObject({ title: 'Release Console · test', level: 'info', url: '/console/devices' });
		await expect(async () => setUp(null).push.test()).rejects.toThrow(/no key pair/);
	});

	it('broadcasts an event to every device whose choice takes its level; none without a key pair', async () => {
		const t = setUp();
		const all = t.addPhone();
		const critical = t.addPhone('critical');
		t.addPhone('none');
		const message = (level: 'info' | 'critical') => ({
			v: 1 as const,
			kind: 'show' as const,
			tag: `event-${level}`,
			title: `Production · ${level}`,
			body: 'A deploy finished.',
			level,
			url: '/p/x/r/y/deploy',
			actions: ['open' as const],
			token: null,
			badge: 0,
			quiet: false,
		});
		expect(await t.push.broadcast(message('info'))).toBe(1);
		expect(await t.push.broadcast(message('critical'))).toBe(2);
		expect(t.said().map((m) => [m.to, m.tag])).toEqual([
			[all.id, 'event-info'],
			[all.id, 'event-critical'],
			[critical.id, 'event-critical'],
		]);
		t.answer(500);
		expect(await t.push.broadcast(message('critical'))).toBe(0);
		expect(await setUp(null).push.broadcast(message('info'))).toBe(0);
	});

	it('carries the page’s own icon count on every push, so a deploy’s or a test’s push never changes the icon', async () => {
		const t = setUp();
		const a = t.addPhone();
		const b = t.addPhone();
		// Before 7 Dec's fix pushes counted open alerts only: with none open but 3 things needing the owner, a deploy's
		// push set the icon to 0 while the page showed 3.
		t.attention.total.mockResolvedValue(3);
		await t.push.broadcast({
			v: 1,
			kind: 'show',
			tag: 'event-deploy',
			title: 'Production · info',
			body: 'A deploy finished.',
			level: 'info',
			url: '/',
			actions: ['open'],
			token: null,
			badge: 0,
			quiet: false,
		});
		await t.push.test();
		await t.push.deviceAdded(a);
		expect(t.said().map((m) => m.badge)).toEqual([3, 3, 3, 3, 3]);
		expect(await t.push.badge()).toBe(3);
		// A push with buttons: each device its own token for that one push.
		await t.push.broadcast(
			{
				v: 1,
				kind: 'show',
				tag: 'event-down',
				title: 'Production · critical',
				body: 'A server is not answering health checks.',
				level: 'critical',
				url: '/',
				actions: ['acknowledge', 'open', 'snooze'],
				token: null,
				badge: 0,
				quiet: false,
			},
			'down-shop-production',
		);
		const tokens = t
			.said()
			.slice(-2)
			.map((m) => m.token);
		expect(new Set(tokens).size).toBe(2);
		expect(tokens.every((x) => x?.startsWith('e'))).toBe(true);
		expect(
			t.push.act(tokens.find((x, i) => t.said().slice(-2)[i]?.to === b.id) as string, 'acknowledge'),
		).toBeNull();
		// The count is read only when a push really goes out.
		const nothing = setUp();
		nothing.addPhone();
		await nothing.push.tick(NOON);
		expect(nothing.attention.total).not.toHaveBeenCalled();
	});

	it('records each delivery and its clearing for the alert’s timeline (D2.6)', async () => {
		const t = setUp();
		t.addPhone();
		t.addPhone();
		const id = t.raise();
		await t.push.tick(NOON);
		t.store.db().prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(new Date(NOON).toISOString(), id);
		await t.push.tick(NOON + 10_000);
		expect(t.alerts.view().recent[0]?.deliveries?.map((d) => [d.device, d.sentAt, d.clearedAt])).toEqual([
			['Phone 1', new Date(NOON).toISOString(), new Date(NOON + 10_000).toISOString()],
			['Phone 2', new Date(NOON).toISOString(), new Date(NOON + 10_000).toISOString()],
		]);
	});

	it('tells every other device that a device was added; none without a key pair', async () => {
		const t = setUp();
		const a = t.addPhone();
		const b = t.addPhone();
		t.answer(500);
		expect(await t.push.deviceAdded(a)).toBe(0);
		t.answer(201);
		expect(await t.push.deviceAdded(a)).toBe(1);
		expect(t.said().at(-1)).toMatchObject({ to: b.id, title: 'Release Console · critical', level: 'critical' });
		expect(await setUp(null).push.deviceAdded(a)).toBe(0);
	});

	it('tells every other device of a cloud change made on the server: generic words, or with names on (A-P2)', async () => {
		const t = setUp();
		const a = t.addPhone();
		const b = t.addPhone('critical');
		t.addPhone('none');
		const change = {
			vendor: 'Cloudflare',
			generic: 'A DNS record was changed from another device.',
			named: 'ftp.sahatextile.com: proxy off',
			url: '/p/saha-textile/r/saha-textile/audit',
		};
		expect(await t.push.changeMade(change, a.id, a.id)).toBe(1);
		expect(t.said().at(-1)).toMatchObject({
			to: b.id,
			title: 'Cloudflare · change made',
			body: 'A DNS record was changed from another device.',
			level: 'critical',
			url: change.url,
		});
		expect(t.said().at(-1)?.tag).toMatch(/^change-[a-f0-9]{12}$/);
		t.devices.setShowNames(true);
		await t.push.changeMade(change, b.id, b.id);
		expect(t.said().at(-1)).toMatchObject({ to: a.id, body: 'ftp.sahatextile.com: proxy off, from Phone 2' });
		expect(await t.push.changeMade(change, null, null)).toBe(2);
		expect(t.said().at(-1)?.body).toBe('ftp.sahatextile.com: proxy off, from a browser not listed in Devices');
		await t.push.changeMade(change, 'a-removed-device', null);
		expect(t.said().at(-1)?.body).toBe('ftp.sahatextile.com: proxy off, from a browser not listed in Devices');
		// Review R5 F12: a device a PIN browser only said it is still hears of the change; only a proven one is left out.
		expect(await t.push.changeMade(change, a.id, null)).toBe(2);
		expect(
			t
				.said()
				.slice(-2)
				.map((x) => x.to),
		).toEqual([a.id, b.id]);
	});

	it('tells a device its push changed from another device: that device alone, whatever its choice (R5 F12)', async () => {
		const t = setUp();
		const a = t.addPhone();
		const quiet = t.addPhone('none');
		expect(
			await t.push.deviceChanged(t.devices.get(quiet.id) as DeviceRow, 'Push for Phone 2: set to none', a.id),
		).toBe(1);
		expect(t.said().at(-1)).toMatchObject({
			to: quiet.id,
			title: 'Release Console · device changed',
			body: 'Push for Phone 2: set to none. If it was not you, remove that device.',
			level: 'critical',
			url: '/console/devices',
		});
		expect(t.said().at(-1)?.tag).toMatch(/^device-changed-[a-f0-9]{12}$/);
		t.devices.setShowNames(true);
		await t.push.deviceChanged(t.devices.get(a.id) as DeviceRow, 'Push for Phone 1: turned off', quiet.id);
		expect(t.said().at(-1)).toMatchObject({
			to: a.id,
			body: 'Push for Phone 1: turned off, from Phone 2. If it was not you, remove that device.',
		});
		await t.push.deviceChanged(t.devices.get(a.id) as DeviceRow, 'x', null);
		expect(t.said().at(-1)?.body).toBe(
			'x, from a browser not listed in Devices. If it was not you, remove that device.',
		);
	});
});

describe('a notification’s buttons (P14)', () => {
	it('acknowledge or snooze that one alert, from a device still listed, for a day', () => {
		const t = setUp();
		const phone = t.addPhone();
		const id = t.raise();
		const token = t.push.actToken(id, phone.id, NOON);
		expect(t.push.act(token, 'acknowledge', NOON)?.acknowledgedAt).not.toBeNull();
		expect(t.devices.get(phone.id)).toMatchObject({ lastWhat: `acknowledged A-${id}` });
		expect(t.store.auditEntries(null)[0]).toMatchObject({ action: 'alert-acknowledged' });
		// The timeline names the device it was acknowledged on, and how (D2.6).
		expect(t.alerts.view().firing.find((a) => a.id === id)?.deliveries).toEqual([
			{
				device: 'Phone 1',
				sentAt: null,
				clearedAt: null,
				acknowledgedAt: new Date(NOON).toISOString(),
				method: 'notification',
				held: null,
			},
		]);
		const other = t.raise();
		expect(t.push.act(t.push.actToken(other, phone.id, NOON), 'snooze', NOON)?.snoozedUntil).toBe(
			new Date(NOON + 3_600_000).toISOString(),
		);
		expect(t.store.auditEntries(null)[0]).toMatchObject({ action: 'alert-snoozed' });
		// Pressed again, or on an alert that has ended: nothing changes, nothing more is recorded.
		const lines = t.store.auditEntries(null).length;
		t.push.act(token, 'acknowledge', NOON + 1000);
		t.store.db().prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(new Date(NOON).toISOString(), other);
		t.push.act(t.push.actToken(other, phone.id, NOON), 'snooze', NOON + 2000);
		expect(t.store.auditEntries(null)).toHaveLength(lines);
		expect(() => t.push.act(token, 'acknowledge', NOON + (ACT_HOURS * 3600 + 1) * 1000)).toThrow(/expired/);
		expect(() => t.push.act(`${token}x`, 'acknowledge', NOON)).toThrow(/expired/);
		expect(() => t.push.act('1.2.3', 'acknowledge', NOON)).toThrow(/expired/);
		expect(() => t.push.act(t.push.actToken(id, 'gone-device-id-xyz', NOON), 'snooze', NOON)).toThrow(/removed/);
	});

	it('hand a push that is not an alert to its keeper, with the device that pressed', () => {
		const t = setUp();
		const phone = t.addPhone();
		const token = t.push.actToken('down-shop-production-2026-12-06T06:30', phone.id, NOON);
		expect(token.startsWith('e')).toBe(true);
		// No keeper yet: nothing to act on, but the press is still the device's last use.
		expect(t.push.act(token, 'acknowledge', NOON)).toBeNull();
		const kept: unknown[] = [];
		t.push.onEventAct((event, action, device, now) => kept.push([event, action, device.name, now]));
		expect(t.push.act(token, 'snooze', NOON)).toBeNull();
		expect(kept).toEqual([['down-shop-production-2026-12-06T06:30', 'snooze', 'Phone 1', NOON]]);
		expect(t.devices.get(phone.id)).toMatchObject({ lastWhat: 'snoozed 1 h a push' });
	});
});

describe('the push controller', () => {
	function controllerSetUp(keys: Record<string, string> | null = KEYS) {
		const t = setUp(keys);
		const lock = new LockService(t.store);
		const session = lock.setup('482913');
		const c = new PushController(t.push, t.devices, lock, t.store);
		const phone = t.addPhone();
		const req = { headers: { 'x-console-session': session } };
		return { ...t, lock, session, c, phone, req };
	}
	const sub = {
		endpoint: 'https://fcm.googleapis.com/fcm/send/new',
		keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
	};

	it('turns push on from the device itself only, and only with a key pair', () => {
		const t = controllerSetUp();
		expect(() => t.c.subscribe(t.req, t.phone.id, { subscription: sub })).toThrow(/device itself/);
		expect(() => t.c.subscribe(t.req, 'unknown-device-id-x', { subscription: sub })).toThrow(/No such device/);
		t.lock.bind(t.session, t.phone.id);
		expect(t.c.subscribe(t.req, t.phone.id, { subscription: sub })).toEqual({ ok: true });
		expect(t.devices.get(t.phone.id)).toMatchObject({ push: { endpoint: sub.endpoint }, pushMode: 'all' });
		const bare = controllerSetUp(null);
		bare.lock.bind(bare.session, bare.phone.id);
		expect(() => bare.c.subscribe(bare.req, bare.phone.id, { subscription: sub })).toThrow(/no key pair/);
	});

	it('sets what a device receives, turns its push off, and changes the wording with the device check', async () => {
		const t = controllerSetUp();
		// Review R5 F12: each takes the device check, is audited, and the device is told first, while push reaches it.
		await expect(t.c.mode(t.req, t.phone.id, { mode: 'none', pin: '000000' })).rejects.toThrow(/Wrong PIN/);
		await expect(t.c.mode(t.req, t.phone.id, { mode: 'none' })).rejects.toThrow();
		expect(t.devices.get(t.phone.id)?.pushMode).toBe('all');
		const before = t.said().length;
		expect(await t.c.mode(t.req, t.phone.id, { mode: 'critical', pin: '482913' })).toEqual({ ok: true });
		expect(t.devices.get(t.phone.id)?.pushMode).toBe('critical');
		expect(t.said().slice(before)).toEqual([
			expect.objectContaining({
				to: t.phone.id,
				body: expect.stringMatching(/^Push for Phone 1: set to critical only\./),
			}),
		]);
		expect(t.store.auditEntries(null)[0]).toMatchObject({
			action: 'push-changed',
			detail: 'Push for Phone 1: set to critical only · from a browser not listed in Devices',
		});
		await expect(t.c.off(t.req, t.phone.id, { pin: '000000' })).rejects.toThrow(/Wrong PIN/);
		expect(t.devices.get(t.phone.id)?.push).not.toBeNull();
		expect(await t.c.off(t.req, t.phone.id, { pin: '482913' })).toEqual({ ok: true });
		expect(t.devices.get(t.phone.id)).toMatchObject({ push: null, pushMode: 'critical' });
		expect(t.said().at(-1)).toMatchObject({ to: t.phone.id, title: 'Release Console · device changed' });
		expect(t.store.auditEntries(null)[0]?.detail).toBe(
			'Push for Phone 1: turned off · from a browser not listed in Devices',
		);
		// A device changing its own push is not told of it; it is still checked and audited.
		const own = controllerSetUp();
		own.lock.bind(own.session, own.phone.id);
		const said = own.said().length;
		await own.c.mode(own.req, own.phone.id, { mode: 'critical', pin: '482913' });
		expect(own.said().length).toBe(said);
		expect(own.store.auditEntries(null)[0]?.detail).toBe('Push for Phone 1: set to critical only · from Phone 1');
		// Another listed device changing it: the phone is told, naming that device.
		const mac = own.addPhone();
		own.lock.bind(own.session, mac.id);
		own.devices.setShowNames(true);
		await own.c.off(own.req, own.phone.id, { pin: '482913' });
		expect(own.said().at(-1)).toMatchObject({
			to: own.phone.id,
			body: 'Push for Phone 1: turned off, from Phone 2. If it was not you, remove that device.',
		});
		expect(() => t.c.wording(t.req, { showNames: true, pin: '000000' })).toThrow(/Wrong PIN/);
		expect(t.c.wording(t.req, { showNames: true, pin: '482913' })).toEqual({ ok: true });
		expect(t.devices.showNames()).toBe(true);
		t.c.wording(t.req, { showNames: false, pin: '482913' });
		expect(t.store.auditEntries(null)[0]).toMatchObject({
			action: 'push-wording',
			detail: 'Lock screens use generic wording',
		});
		// Quiet hours for every device (devices brief 2 · B), with the device check; none at all is an empty window.
		const quiet = { from: '22:30', to: '06:30', timeZone: 'Asia/Kolkata', off: false };
		expect(() => t.c.quiet(t.req, { ...quiet, pin: '000000' })).toThrow(/Wrong PIN/);
		expect(() => t.c.quiet(t.req, { ...quiet, timeZone: 'Mars/Olympus', pin: '482913' })).toThrow(/not known/);
		expect(t.c.quiet(t.req, { ...quiet, pin: '482913' })).toEqual({ ok: true });
		expect(t.devices.quiet()).toEqual({ from: '22:30', to: '06:30', timeZone: 'Asia/Kolkata' });
		expect(t.store.auditEntries(null)[0]?.detail).toBe('Quiet hours 22:30 – 06:30 (Asia/Kolkata)');
		t.c.quiet(t.req, { ...quiet, off: true, pin: '482913' });
		expect(t.devices.quiet()).toEqual({ from: '00:00', to: '00:00', timeZone: 'Asia/Kolkata' });
		expect(t.store.auditEntries(null)[0]?.detail).toBe('No quiet hours');
		expect(() => t.c.quiet(t.req, { ...quiet, from: '25:00', pin: '482913' })).toThrow();
		expect(await t.c.test()).toEqual({ sent: 0 });
		const id = t.raise();
		expect(t.c.act({ token: t.push.actToken(id, t.phone.id), action: 'acknowledge' })).toEqual({ ok: true });
		expect(() => t.c.act({ token: 'short', action: 'acknowledge' })).toThrow();
	});
});
