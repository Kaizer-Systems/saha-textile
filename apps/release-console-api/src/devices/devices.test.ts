import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SoftAuthenticator } from './authenticator.fixture.js';
import { DEFAULT_QUIET, DevicesStore } from './devices-store.js';
import { DevicesController, pageOrigin } from './devices.controller.js';
import { CEREMONY_SECONDS, DevicesService, MAX_PENDING } from './devices.service.js';
import { AccountsStore } from '../accounts/accounts-store.js';
import { setUpBy, signIn } from '../accounts/person.fixture.js';
import { KeySourceService } from '../keys/key-source.js';
import { pushedList } from '../push/push-kinds.js';
import { LockService, MAX_TRIES } from '../lock/lock.service.js';
import { PublicAddress } from '../server-mode/public-address.js';
import { ConsoleStore } from '../store/console-store.js';

import type { PushService } from '../push/push.service.js';
import type { AddDevice } from '@saha-textile/release-console-contracts';

const PIN = '482913';

function setUp(keys: { publicKey: string } | null = null) {
	const store = new ConsoleStore();
	const accounts = new AccountsStore(store);
	const lock = new LockService(store, accounts);
	const devices = new DevicesStore(store);
	const push = {
		keys: vi.fn(() => keys),
		deviceAdded: vi.fn(async () => 0),
		deviceChanged: vi.fn(async () => 1),
		forget: vi.fn(),
	};
	const service = new DevicesService(
		devices,
		lock,
		store,
		push as unknown as PushService,
		new PublicAddress(new KeySourceService()),
		accounts,
	);
	const session = setUpBy(lock, PIN);
	const me = lock.accountOf(session)?.id as string;
	return { store, lock, devices, push, service, session, me };
}

const phone = { name: 'iPhone · installed app', proof: 'Face ID · passkey', platform: 'iphone' as const };

/** Adds a device with a new passkey made by `auth`, the way the Devices screen does. */
function addWithPasskey(t: ReturnType<typeof setUp>, auth: SoftAuthenticator, session = t.session, pin = PIN) {
	const { ticket, options } = t.service.addOptions(session, phone.name);
	return t.service.add(session, { ...phone, pin, passkey: { ticket, credential: auth.register(options.challenge) } });
}

const PUBLIC = 'https://console.sahatextile.com';
beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-devices-'));
	process.env['CONSOLE_ORIGIN'] = 'http://localhost:4400';
	// Its own key file: the Mac's public address, as pnpm console:env writes it.
	process.env['CONSOLE_KEYS_FILE'] = join(process.env['CONSOLE_DATA_DIR'], 'console.env');
	writeFileSync(process.env['CONSOLE_KEYS_FILE'], `CONSOLE_PUBLIC_URL=${PUBLIC}\n`);
});
afterEach(() => {
	vi.useRealTimers();
	delete process.env['CONSOLE_DATA_DIR'];
	delete process.env['CONSOLE_ORIGIN'];
	delete process.env['CONSOLE_KEYS_FILE'];
});

describe('adding a device (D2.8 + Add this device)', () => {
	it('saves its passkey, ties the session to it, records it and tells the other devices', () => {
		const t = setUp({ publicKey: 'BPUB' });
		const { options } = t.service.addOptions(t.session, 'iPhone');
		expect(options).toMatchObject({
			rp: { id: 'localhost', name: 'Release Console' },
			user: { name: 'asha · iPhone', displayName: 'Release Console · asha · iPhone' },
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
		expect(view.push).toEqual({
			available: true,
			publicKey: 'BPUB',
			quiet: DEFAULT_QUIET,
			showNames: false,
			// What gets pushed comes from the one list the push service takes its levels from.
			pushed: pushedList(),
		});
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
			account: null,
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
		for (let i = 0; i < MAX_TRIES; i++) expect(() => signIn(t.lock, '000000')).toThrow();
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
		// A passkey check on a PIN session proves that session's device (review R5 F12).
		const pinSession = signIn(t.lock, PIN);
		const again = t.service.checkOptions(pinSession, added.id);
		t.service.check(pinSession, again.ticket, auth.assert(again.options.challenge));
		expect(t.lock.provenDeviceOf(pinSession)).toBe(added.id);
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
		const later = signIn(t.lock, PIN);
		expect(() => t.service.seen(later, 'unknown-device-id-x', PIN)).toThrow(/No such device/);
		// Review R5 F12: saying which device a browser is takes the device check and is audited.
		expect(() => t.service.seen(later, linux.id, '000000')).toThrow(/Wrong PIN/);
		expect(t.lock.deviceOf(later)).toBeNull();
		t.service.seen(later, linux.id, PIN);
		expect(t.lock.deviceOf(later)).toBe(linux.id);
		expect(t.store.auditEntries(null)[0]).toMatchObject({
			action: 'device-seen',
			detail: `A browser signed in with the PIN says it is ${phone.name} (not proven by its passkey)`,
		});
		// Said, not proven: a cloud change from this session still reaches that device's push, so nobody is pushed now.
		expect(t.lock.provenDeviceOf(later)).toBeNull();
		expect(t.push.deviceChanged).not.toHaveBeenCalled();
		// A device added with the PIN only is not proven either.
		expect(t.lock.provenDeviceOf(t.session)).toBeNull();
		// A change made on a session with no device is still confirmed, and no device is marked.
		expect(() => t.lock.confirm(signIn(t.lock, PIN), PIN, 'x')).not.toThrow();
		// Its own passkey proves a device: one made on this session, or a passkey sign-in.
		const auth = new SoftAuthenticator();
		const fresh = signIn(t.lock, PIN);
		const keyed = addWithPasskey(t, auth, fresh);
		expect(t.lock.provenDeviceOf(fresh)).toBe(keyed.id);
		const r = t.service.signInOptions(keyed.id);
		const signedIn = t.service.signIn(r.ticket, auth.assert(r.options.challenge)).session;
		expect(t.lock.provenDeviceOf(signedIn)).toBe(keyed.id);
		// Then said to be another device, the session is no longer proven.
		t.service.seen(signedIn, linux.id, PIN);
		expect(t.lock.provenDeviceOf(signedIn)).toBeNull();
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
		t.devices.remove('unknown-device-id-x');
		expect(t.devices.all()).toHaveLength(1);
		// A second store on the same database finds the tables made.
		expect(new DevicesStore(t.store).all()).toHaveLength(1);
	});
});

describe('passkeys at the console’s two addresses (the Mac behind the tunnel)', () => {
	const at = (origin: string) => new SoftAuthenticator(-7, new URL(origin).hostname, origin);

	it('makes and checks each passkey at the address it was made at, and offers it only there', () => {
		const t = setUp();
		const local = at('http://localhost:4400');
		const remote = at(PUBLIC);
		const made = (auth: SoftAuthenticator, origin: string | null) => {
			const { ticket, options } = t.service.addOptions(t.session, phone.name, origin);
			expect(options.rp.id).toBe(new URL(auth.origin).hostname);
			return t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket, credential: auth.register(options.challenge) },
			});
		};
		const here = made(local, null);
		const there = made(remote, PUBLIC);
		expect(t.devices.get(here.id)?.rpId).toBe('localhost');
		expect(t.devices.get(there.id)?.rpId).toBe('console.sahatextile.com');
		// The lock screen offers each passkey only at its own address.
		expect(t.service.hint(there.id, PUBLIC).passkey).toBe(true);
		expect(t.service.hint(there.id, 'http://localhost:4400').passkey).toBe(false);
		expect(t.service.hint(here.id).passkey).toBe(true);
		expect(t.service.signInOptions(here.id, PUBLIC).options).toMatchObject({
			rpId: 'console.sahatextile.com',
			allowCredentials: [],
		});
		// Signing in through the public address with its passkey.
		const r = t.service.signInOptions(there.id, PUBLIC);
		expect(t.service.signIn(r.ticket, remote.assert(r.options.challenge)).device).toBe(there.id);
		// A passkey of the other address is refused, even when the browser offered it.
		const wrong = t.service.signInOptions(null, PUBLIC);
		expect(() => t.service.signIn(wrong.ticket, local.assert(wrong.options.challenge))).toThrow(/not listed/);
		// The device check works where the passkey belongs, and says why it does not elsewhere.
		const c = t.service.checkOptions(t.session, there.id, PUBLIC);
		expect(t.service.check(t.session, c.ticket, remote.assert(c.options.challenge))).toMatch(/^\d{6}$/);
		expect(() => t.service.checkOptions(t.session, there.id, 'http://localhost:4400')).toThrow(/other address/);
	});

	it('takes a page it does not know as its own page, so the browser’s answer from elsewhere is refused', () => {
		const t = setUp();
		const stranger = at('https://evil.test');
		const { ticket, options } = t.service.addOptions(t.session, phone.name, 'https://evil.test');
		expect(options.rp.id).toBe('localhost');
		expect(() =>
			t.service.add(t.session, {
				...phone,
				pin: PIN,
				passkey: { ticket, credential: stranger.register(options.challenge) },
			}),
		).toThrow(/another address/);
	});

	it('reads a device added before the address was kept as one of the console’s own page', () => {
		const t = setUp();
		const local = at('http://localhost:4400');
		const { ticket, options } = t.service.addOptions(t.session, phone.name);
		const d = t.service.add(t.session, {
			...phone,
			pin: PIN,
			passkey: { ticket, credential: local.register(options.challenge) },
		});
		t.store.db().prepare('UPDATE devices SET rp_id = NULL').run();
		expect(t.service.hint(d.id).passkey).toBe(true);
		expect(t.service.hint(d.id, PUBLIC).passkey).toBe(false);
	});

	it('adds the column to a table made before it, and brings the tables up at start', () => {
		const t = setUp();
		t.store.db().exec('DROP TABLE IF EXISTS devices');
		t.store
			.db()
			.exec(
				"CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, proof TEXT NOT NULL, platform TEXT NOT NULL, credential_id TEXT UNIQUE, public_key TEXT, alg INTEGER, sign_count INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]', push TEXT, push_mode TEXT NOT NULL DEFAULT 'all', push_since TEXT, created_at TEXT NOT NULL, last_used_at TEXT, last_what TEXT, last_sign_in TEXT)",
			);
		const fresh = new DevicesStore(t.store);
		fresh.onModuleInit();
		const columns = t.store.db().prepare('PRAGMA table_info(devices)').all() as { name: string }[];
		expect(columns.map((c) => c.name)).toContain('rp_id');
	});
});

describe('a phone’s passkey on a device without its own (devices brief 2 · C)', () => {
	it('is offered only when a listed phone has a passkey here, and swaps its answer for a one-time code', () => {
		const t = setUp();
		expect(t.service.phonePasskey(t.session)).toEqual({ available: false, name: null });
		expect(() => t.service.phoneCheckOptions(t.session)).toThrow(/No phone with a passkey here/);
		// A Mac's passkey is not a phone's; an iPhone's made at the public address works there only.
		const macAuth = new SoftAuthenticator(-7, 'console.sahatextile.com', PUBLIC);
		const m = t.service.addOptions(t.session, 'Mac', PUBLIC);
		t.service.add(t.session, {
			name: 'Mac · Chrome',
			proof: 'Touch ID · passkey',
			platform: 'mac',
			pin: PIN,
			passkey: { ticket: m.ticket, credential: macAuth.register(m.options.challenge) },
		});
		expect(t.service.phonePasskey(t.session, PUBLIC).available).toBe(false);
		const iphone = new SoftAuthenticator(-7, 'console.sahatextile.com', PUBLIC);
		const { ticket, options } = t.service.addOptions(t.session, 'iPhone', PUBLIC);
		const listed = t.service.add(t.session, {
			...phone,
			pin: PIN,
			passkey: { ticket, credential: iphone.register(options.challenge) },
		});
		expect(t.service.phonePasskey(t.session)).toEqual({ available: false, name: null });
		expect(t.service.phonePasskey(t.session, PUBLIC)).toEqual({ available: true, name: phone.name });
		const linux = signIn(t.lock, PIN);
		const asked = t.service.phoneCheckOptions(linux, PUBLIC);
		// Over the browser's own QR code: the phone's passkey, by the hybrid way only.
		expect(asked.options.allowCredentials).toEqual([{ type: 'public-key', id: iphone.id, transports: ['hybrid'] }]);
		const code = t.service.phoneCheck(linux, asked.ticket, iphone.assert(asked.options.challenge));
		expect(code).toMatch(/^\d{6}$/);
		expect(() => t.lock.confirm(linux, code, 'restart a container')).not.toThrow();
		expect(t.devices.get(listed.id)?.lastWhat).toBe('approved a change on another device');
		// The Linux session stays its own: the phone's check does not make it the phone.
		expect(t.lock.deviceOf(linux)).toBeNull();
		// Another passkey (here the Mac's) is refused; so is a bad signature.
		const again = t.service.phoneCheckOptions(linux, PUBLIC);
		expect(() => t.service.phoneCheck(linux, again.ticket, macAuth.assert(again.options.challenge))).toThrow(
			/not one of your listed phones/,
		);
		const bad = t.service.phoneCheckOptions(linux, PUBLIC);
		expect(() =>
			t.service.phoneCheck(
				linux,
				bad.ticket,
				iphone.assert(bad.options.challenge, { signature: Buffer.from('x') }),
			),
		).toThrow(/does not match/);
	});
});

describe('the page a passkey request comes from', () => {
	it('reads the Origin, else the Referer’s origin, else nothing', () => {
		expect(pageOrigin({ headers: { origin: PUBLIC } })).toBe(PUBLIC);
		expect(pageOrigin({ headers: { origin: [PUBLIC, 'x'] } })).toBe(PUBLIC);
		expect(pageOrigin({ headers: { origin: 'null', referer: `${PUBLIC}/lock?x=1` } })).toBe(PUBLIC);
		expect(pageOrigin({ headers: { referer: 'not an address' } })).toBeNull();
		expect(pageOrigin({ headers: {} })).toBeNull();
	});
});

describe('the devices controller', () => {
	it('reads each request with the shared contracts and hands it to the service', async () => {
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
			phonePasskey: vi.fn(() => 'phone-passkey'),
			phoneCheckOptions: vi.fn(() => 'phone-check-options'),
			phoneCheck: vi.fn(() => '654321'),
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
		expect(c.hint(req, id)).toBe('hint');
		expect(service.hint).toHaveBeenLastCalledWith(id, null);
		expect(() => c.hint(req, 'bad id')).toThrow(/device id/);
		expect(c.addOptions({ headers: { ...req.headers, origin: PUBLIC } }, { name: 'iPhone' })).toBe('add-options');
		expect(service.addOptions).toHaveBeenLastCalledWith('s', 'iPhone', PUBLIC);
		expect(c.add(req, { ...phone, pin: PIN, passkey: null })).toBe('added');
		expect(c.remove(req, id, { pin: PIN })).toEqual({ ok: true });
		expect(c.seen(req, id, { pin: PIN })).toEqual({ ok: true });
		expect(service.seen).toHaveBeenLastCalledWith('s', id, PIN);
		expect(() => c.seen(req, id, {})).toThrow();
		expect(c.signInOptions(req, undefined)).toBe('sign-in-options');
		expect(service.signInOptions).toHaveBeenLastCalledWith(null, null);
		c.signInOptions({ headers: { referer: `${PUBLIC}/console` } }, { device: id });
		expect(service.signInOptions).toHaveBeenLastCalledWith(id, PUBLIC);
		expect(c.signIn({ ticket, credential })).toBe('signed-in');
		expect(c.checkOptions(req, { device: id })).toBe('check-options');
		expect(service.checkOptions).toHaveBeenLastCalledWith('s', id, null);
		expect(c.check(req, { ticket, credential })).toEqual({ code: '123456' });
		expect(c.phonePasskey(req)).toBe('phone-passkey');
		expect(c.phoneCheckOptions(req)).toBe('phone-check-options');
		expect(c.phoneCheck(req, { ticket, credential })).toEqual({ code: '654321' });
		expect(service.phoneCheck).toHaveBeenCalledWith('s', ticket, expect.objectContaining({ id: 'a' }));
		expect(service.check).toHaveBeenCalledWith('s', ticket, expect.objectContaining({ id: 'a' }));
	});
});
