import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SoftAuthenticator } from './authenticator.fixture.js';
import { DEFAULT_QUIET, DevicesStore } from './devices-store.js';
import { DevicesController } from './devices.controller.js';
import { CEREMONY_SECONDS, DevicesService, MAX_PENDING } from './devices.service.js';
import { LockService, MAX_TRIES } from '../lock/lock.service.js';
import { ConsoleStore } from '../store/console-store.js';

import type { PushService } from '../push/push.service.js';
import type { AddDevice } from '@saha-textile/release-console-contracts';

const PIN = '482913';

function setUp(keys: { publicKey: string } | null = null) {
	const store = new ConsoleStore();
	const lock = new LockService(store);
	const devices = new DevicesStore(store);
	const push = {
		keys: vi.fn(() => keys),
		deviceAdded: vi.fn(async () => 0),
		forget: vi.fn(),
	};
	const service = new DevicesService(devices, lock, store, push as unknown as PushService);
	const session = lock.setup(PIN);
	return { store, lock, devices, push, service, session };
}

const phone = { name: 'iPhone · installed app', proof: 'Face ID · passkey', platform: 'iphone' as const };

/** Adds a device with a new passkey made by `auth`, the way the Devices screen does. */
function addWithPasskey(t: ReturnType<typeof setUp>, auth: SoftAuthenticator, session = t.session, pin = PIN) {
	const { ticket, options } = t.service.addOptions(session, phone.name);
	return t.service.add(session, { ...phone, pin, passkey: { ticket, credential: auth.register(options.challenge) } });
}

beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-devices-'));
	process.env['CONSOLE_ORIGIN'] = 'http://localhost:4400';
});
afterEach(() => {
	vi.useRealTimers();
	delete process.env['CONSOLE_DATA_DIR'];
	delete process.env['CONSOLE_ORIGIN'];
});

describe('adding a device (D2.8 + Add this device)', () => {
	it('saves its passkey, ties the session to it, records it and tells the other devices', () => {
		const t = setUp({ publicKey: 'BPUB' });
		const { options } = t.service.addOptions(t.session, 'iPhone');
		expect(options).toMatchObject({
			rp: { id: 'localhost', name: 'Release Console' },
			user: { name: 'owner · iPhone', displayName: 'Release Console · iPhone' },
			pubKeyCredParams: [
				{ type: 'public-key', alg: -7 },
				{ type: 'public-key', alg: -8 },
				{ type: 'public-key', alg: -257 },
			],
			authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
			attestation: 'none',
			excludeCredentials: [],
		});
		const auth = new SoftAuthenticator();
		const added = addWithPasskey(t, auth);
		expect(added).toMatchObject({ ...phone, passkey: true, current: true, push: { on: false, mode: 'all' } });
		expect(t.lock.deviceOf(t.session)).toBe(added.id);
		expect(t.push.deviceAdded).toHaveBeenCalledWith(expect.objectContaining({ id: added.id }));
		expect(t.store.auditEntries(null)[0]).toMatchObject({
			action: 'device-added',
			detail: 'iPhone · installed app · Face ID · passkey',
		});
		const view = t.service.view(t.session);
		expect(view.push).toEqual({ available: true, publicKey: 'BPUB', quiet: DEFAULT_QUIET, showNames: false });
		expect(view.devices).toHaveLength(1);
		expect(t.service.view(undefined).devices[0]?.current).toBe(false);
	});

	it('adds a device that has no passkey (it uses the PIN) and lists push as unavailable without keys', () => {
		const t = setUp();
		const linux: AddDevice = {
			name: 'Ubuntu desktop · Chrome',
			proof: 'Console PIN (no fingerprint offered to websites)',
			platform: 'linux',
			pin: PIN,
			passkey: null,
		};
		expect(t.service.add(t.session, linux)).toMatchObject({ passkey: false, current: true });
		expect(t.service.view(t.session).push).toMatchObject({ available: false, publicKey: null });
	});

	it('refuses a stale request, a bad passkey, a passkey listed already and a wrong device check', () => {
		const t = setUp();
		const auth = new SoftAuthenticator();
		const { ticket, options } = t.service.addOptions(t.session, 'x');
		const credential = auth.register(options.challenge);
		expect(() => t.service.add('other', { ...phone, pin: PIN, passkey: { ticket, credential } })).toThrow(
			/expired/,
		);
		const again = t.service.addOptions(t.session, 'x');
		expect(() =>
			t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket: again.ticket, credential: auth.register(again.options.challenge, { flags: 0x41 }) },
			}),
		).toThrow(/did not check your face/);
		addWithPasskey(t, auth);
		expect(() => addWithPasskey(t, auth)).toThrow(/listed already/);
		expect(() => addWithPasskey(t, new SoftAuthenticator(), t.session, '000000')).toThrow(/Wrong PIN/);
		const unreadable = t.service.addOptions(t.session, 'x');
		const broken = auth.register(unreadable.options.challenge);
		broken.response.attestationObject = 'Xw';
		expect(() =>
			t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket: unreadable.ticket, credential: broken },
			}),
		).toThrow(/cannot be read/);
	});

	it('lets waiting requests expire after 2 minutes, and keeps at most 64', () => {
		vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
		const t = setUp();
		const first = t.service.addOptions(t.session, 'x');
		vi.setSystemTime(Date.now() + (CEREMONY_SECONDS + 1) * 1000);
		const auth = new SoftAuthenticator();
		expect(() =>
			t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket: first.ticket, credential: auth.register(first.options.challenge) },
			}),
		).toThrow(/expired/);
		const late = t.service.addOptions(t.session, 'x');
		vi.setSystemTime(Date.now() + (CEREMONY_SECONDS + 1) * 1000);
		const tickets = Array.from({ length: MAX_PENDING + 1 }, () => t.service.addOptions(t.session, 'x'));
		const oldest = tickets[0] as (typeof tickets)[number];
		expect(() =>
			t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket: oldest.ticket, credential: auth.register(oldest.options.challenge) },
			}),
		).toThrow(/expired/);
		expect(() =>
			t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket: late.ticket, credential: auth.register(late.options.challenge) },
			}),
		).toThrow(/expired/);
		const newest = tickets.at(-1) as (typeof tickets)[number];
		expect(
			t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket: newest.ticket, credential: auth.register(newest.options.challenge) },
			}).passkey,
		).toBe(true);
	});
});

describe('signing in with a passkey (the lock screen)', () => {
	it('offers this device’s own passkey, or any when the device is unknown or has none', () => {
		const t = setUp();
		const auth = new SoftAuthenticator();
		const added = addWithPasskey(t, auth);
		expect(t.service.signInOptions(added.id).options.allowCredentials).toEqual([
			{ type: 'public-key', id: auth.id, transports: ['internal', 'hybrid'] },
		]);
		expect(t.service.signInOptions(null).options).toMatchObject({
			rpId: 'localhost',
			userVerification: 'required',
			allowCredentials: [],
		});
		expect(t.service.signInOptions('unknown-device-id-x').options.allowCredentials).toEqual([]);
		t.store.db().prepare("UPDATE devices SET transports = '[]'").run();
		expect(t.service.signInOptions(added.id).options.allowCredentials).toEqual([
			{ type: 'public-key', id: auth.id },
		]);
	});

	it('opens a 12-hour session tied to the device, and records the sign-in', () => {
		const t = setUp();
		const auth = new SoftAuthenticator();
		const added = addWithPasskey(t, auth);
		const { ticket, options } = t.service.signInOptions(added.id);
		const answer = t.service.signIn(ticket, auth.assert(options.challenge));
		expect(answer.device).toBe(added.id);
		expect(t.lock.deviceOf(answer.session)).toBe(added.id);
		expect(t.service.hint(added.id)).toMatchObject({ passkey: true, name: phone.name, platform: 'iphone' });
		expect(t.service.hint(added.id).lastSignIn).not.toBeNull();
		expect(t.service.hint('unknown-device-id-x')).toEqual({
			passkey: false,
			name: null,
			proof: null,
			platform: null,
			lastSignIn: null,
		});
		expect(t.store.auditEntries(null)[0]).toMatchObject({ action: 'unlock' });
	});

	it('refuses an unlisted passkey, another device’s, a bad signature, and any sign-in while locked out', () => {
		const t = setUp();
		const auth = new SoftAuthenticator();
		const other = new SoftAuthenticator();
		const added = addWithPasskey(t, auth);
		addWithPasskey(t, other);
		const ask = (device: string | null = null) => t.service.signInOptions(device);
		let r = ask();
		expect(() => t.service.signIn(r.ticket, new SoftAuthenticator().assert(r.options.challenge))).toThrow(
			/not listed/,
		);
		r = ask(added.id);
		expect(() => t.service.signIn(r.ticket, other.assert(r.options.challenge))).toThrow(/not listed/);
		r = ask();
		expect(() =>
			t.service.signIn(r.ticket, auth.assert(r.options.challenge, { signature: Buffer.from('x') })),
		).toThrow(/does not match/);
		expect(t.store.auditEntries(null)[0]).toMatchObject({ action: 'unlock-failed' });
		for (let i = 0; i < MAX_TRIES; i++) expect(() => t.lock.unlock('000000')).toThrow();
		r = ask();
		expect(() => t.service.signIn(r.ticket, auth.assert(r.options.challenge))).toThrow(/too many/);
	});
});

describe('the device check for a change', () => {
	it('swaps this device’s passkey for a one-time code the change sends as its PIN', () => {
		const t = setUp();
		const auth = new SoftAuthenticator(-8);
		const added = addWithPasskey(t, auth);
		const { ticket, options } = t.service.checkOptions(t.session, added.id);
		expect(options.allowCredentials).toEqual([
			{ type: 'public-key', id: auth.id, transports: ['internal', 'hybrid'] },
		]);
		const code = t.service.check(t.session, ticket, auth.assert(options.challenge));
		expect(() => t.lock.confirm(t.session, code, 'restart a container')).not.toThrow();
		expect(t.service.view(t.session).devices[0]).toMatchObject({ lastWhat: 'restart a container' });
	});

	it('refuses a device without a passkey, another device’s passkey, and a bad or unreadable signature', () => {
		const t = setUp();
		const auth = new SoftAuthenticator();
		const other = new SoftAuthenticator();
		const added = addWithPasskey(t, auth);
		addWithPasskey(t, other);
		const pinOnly = t.service.add(t.session, { ...phone, platform: 'linux', pin: PIN, passkey: null });
		expect(() => t.service.checkOptions(t.session, pinOnly.id)).toThrow(/no passkey/);
		expect(() => t.service.checkOptions(t.session, 'unknown-device-id-x')).toThrow(/no passkey/);
		let r = t.service.checkOptions(t.session, added.id);
		expect(() => t.service.check(t.session, r.ticket, other.assert(r.options.challenge))).toThrow(
			/not this device/,
		);
		r = t.service.checkOptions(t.session, added.id);
		expect(() => t.service.check(t.session, r.ticket, new SoftAuthenticator().assert(r.options.challenge))).toThrow(
			/not this device/,
		);
		r = t.service.checkOptions(t.session, added.id);
		expect(() => t.service.check(t.session, r.ticket, auth.assert(r.options.challenge, { flags: 0x01 }))).toThrow(
			/did not check/,
		);
		// A saved key that is damaged is the console's own fault: it is not worded as the passkey's.
		t.store.db().prepare('UPDATE devices SET public_key = ? WHERE id = ?').run('AAAA', added.id);
		r = t.service.checkOptions(t.session, added.id);
		expect(() => t.service.check(t.session, r.ticket, auth.assert(r.options.challenge))).toThrow(
			expect.not.objectContaining({ status: 403 }),
		);
	});
});

describe('removing a device, and a PIN device saying who it is', () => {
	it('ends its passkey, its sessions and its push at once', () => {
		const t = setUp();
		const auth = new SoftAuthenticator();
		const added = addWithPasskey(t, auth);
		const r = t.service.signInOptions(added.id);
		const phoneSession = t.service.signIn(r.ticket, auth.assert(r.options.challenge)).session;
		expect(() => t.service.remove(t.session, 'unknown-device-id-x', PIN)).toThrow(/No such device/);
		t.service.remove(t.session, added.id, PIN);
		expect(t.lock.valid(phoneSession)).toBe(false);
		expect(t.push.forget).toHaveBeenCalledWith(added.id);
		expect(t.service.view(t.session).devices).toEqual([]);
		expect(t.store.auditEntries(null)[0]).toMatchObject({ action: 'device-removed' });
	});

	it('ties a PIN session to a listed device and marks it used', () => {
		const t = setUp();
		const linux = t.service.add(t.session, { ...phone, platform: 'linux', pin: PIN, passkey: null });
		const later = t.lock.unlock(PIN);
		expect(() => t.service.seen(later, 'unknown-device-id-x')).toThrow(/No such device/);
		t.service.seen(later, linux.id);
		expect(t.lock.deviceOf(later)).toBe(linux.id);
		// A change made on a session with no device is still confirmed, and no device is marked.
		expect(() => t.lock.confirm(t.lock.unlock(PIN), PIN, 'x')).not.toThrow();
	});
});

describe('the devices’ table', () => {
	it('reads damaged values as absent, and keeps the push settings', () => {
		const t = setUp();
		const linux = t.service.add(t.session, { ...phone, platform: 'linux', pin: PIN, passkey: null });
		t.store
			.db()
			.prepare(
				"UPDATE devices SET platform = 'toaster', push_mode = 'loud', push = '{', transports = '{}' WHERE id = ?",
			)
			.run(linux.id);
		expect(t.devices.get(linux.id)).toMatchObject({
			platform: 'other',
			pushMode: 'all',
			push: null,
			transports: [],
		});
		t.store
			.db()
			.prepare('UPDATE devices SET push = ? WHERE id = ?')
			.run(JSON.stringify({ endpoint: 'https://evil.test/' }), linux.id);
		expect(t.devices.get(linux.id)?.push).toBeNull();
		const sub = {
			endpoint: 'https://fcm.googleapis.com/x',
			expirationTime: null,
			keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
		};
		t.devices.setPush(linux.id, sub, 'critical', '2026-12-06T10:00:00.000Z');
		expect(t.devices.get(linux.id)).toMatchObject({
			push: sub,
			pushMode: 'critical',
			pushSince: '2026-12-06T10:00:00.000Z',
		});
		t.devices.setPushMode(linux.id, 'none');
		t.devices.setPush(linux.id, null, 'none');
		expect(t.devices.get(linux.id)).toMatchObject({ push: null, pushSince: null, pushMode: 'none' });
		expect(t.devices.quiet()).toEqual(DEFAULT_QUIET);
		t.devices.setQuiet({ from: '22:00', to: '06:30', timeZone: 'Asia/Kolkata' });
		expect(t.devices.quiet().from).toBe('22:00');
		t.devices.setSetting('quiet-hours', 'not json');
		expect(t.devices.quiet()).toEqual(DEFAULT_QUIET);
		t.devices.setShowNames(true);
		expect(t.devices.showNames()).toBe(true);
		expect(t.devices.setting('missing')).toBeNull();
		expect(t.devices.remove('unknown-device-id-x')).toBe(false);
		// A second store on the same database finds the tables made.
		expect(new DevicesStore(t.store).all()).toHaveLength(1);
	});
});

describe('the devices controller', () => {
	it('reads each request with the shared contracts and hands it to the service', () => {
		const service = {
			view: vi.fn(() => 'view'),
			hint: vi.fn(() => 'hint'),
			addOptions: vi.fn(() => 'add-options'),
			add: vi.fn(() => 'added'),
			remove: vi.fn(),
			seen: vi.fn(),
			signInOptions: vi.fn(() => 'sign-in-options'),
			signIn: vi.fn(() => 'signed-in'),
			checkOptions: vi.fn(() => 'check-options'),
			check: vi.fn(() => '123456'),
		};
		const c = new DevicesController(service as unknown as DevicesService);
		const req = { headers: { 'x-console-session': 's' } };
		const id = 'd'.repeat(22);
		const credential = {
			id: 'a',
			rawId: 'a',
			type: 'public-key',
			response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' },
		};
		const ticket = 't'.repeat(20);
		expect(c.view(req)).toBe('view');
		expect(c.hint(id)).toBe('hint');
		expect(() => c.hint('bad id')).toThrow(/device id/);
		expect(c.addOptions(req, { name: 'iPhone' })).toBe('add-options');
		expect(c.add(req, { ...phone, pin: PIN, passkey: null })).toBe('added');
		expect(c.remove(req, id, { pin: PIN })).toEqual({ ok: true });
		expect(c.seen(req, id)).toEqual({ ok: true });
		expect(c.signInOptions(undefined)).toBe('sign-in-options');
		expect(service.signInOptions).toHaveBeenLastCalledWith(null);
		c.signInOptions({ device: id });
		expect(service.signInOptions).toHaveBeenLastCalledWith(id);
		expect(c.signIn({ ticket, credential })).toBe('signed-in');
		expect(c.checkOptions(req, { device: id })).toBe('check-options');
		expect(c.check(req, { ticket, credential })).toEqual({ code: '123456' });
		expect(service.check).toHaveBeenCalledWith('s', ticket, expect.objectContaining({ id: 'a' }));
	});
});
