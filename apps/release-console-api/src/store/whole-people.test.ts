import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConsoleStore } from './console-store.js';
import { type Press, rowsOf } from './whole.fixture.js';
import { AccountCodes } from '../accounts/account-codes.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { AccountsStore } from '../accounts/accounts-store.js';
import { ASHA, ROHAN, jpegOf, setUpBy, signIn } from '../accounts/person.fixture.js';
import { resetPin } from '../accounts/reset-pin.js';
import { SoftAuthenticator } from '../devices/authenticator.fixture.js';
import { DeviceJoins } from '../devices/device-joins.js';
import { DevicesStore } from '../devices/devices-store.js';
import { DevicesService } from '../devices/devices.service.js';
import { KeySourceService } from '../keys/key-source.js';
import { LocalAlerts, type Readings } from '../local/local-alerts.js';
import { LockService } from '../lock/lock.service.js';
import { SESSION_HEADER } from '../lock/session.guard.js';
import { PushController } from '../push/push.controller.js';
import { PushEvents } from '../push/push-events.js';
import { PushService } from '../push/push.service.js';
import { makeVapidKeys } from '../push/web-push.js';
import { PublicAddress } from '../server-mode/public-address.js';

/** What people, their devices and their pushes save: each press whole, or not at all. */
const PIN = '482913';
const HIS_PIN = '135790';
const NOON = Date.parse('2026-12-06T06:30:00Z');
const VAPID = makeVapidKeys();

function setUp() {
	const dir = mkdtempSync(join(tmpdir(), 'release-console-whole-'));
	process.env['CONSOLE_DATA_DIR'] = dir;
	process.env['CONSOLE_KEYS_FILE'] = join(dir, 'console.env');
	writeFileSync(
		process.env['CONSOLE_KEYS_FILE'],
		`CONSOLE_PUSH_PUBLIC_KEY=${VAPID.publicKey}\nCONSOLE_PUSH_PRIVATE_KEY=${VAPID.privateKey}\nCONSOLE_PUSH_SUBJECT=mailto:owner@example.com\n`,
	);
	const store = new ConsoleStore();
	const keys = new KeySourceService();
	const accounts = new AccountsStore(store);
	const codes = new AccountCodes(store);
	const lock = new LockService(store, accounts);
	const devices = new DevicesStore(store);
	devices.onModuleInit();
	const alerts = new LocalAlerts(store);
	const push = new PushService(store, devices, keys, alerts, { total: async () => 0 });
	const address = new PublicAddress(keys);
	const service = new DevicesService(devices, lock, store, push, address, accounts);
	const joins = new DeviceJoins(devices, service, lock, store, push, address, accounts);
	const people = new AccountsService(accounts, codes, lock, devices, push, address, store);
	const events = new PushEvents(store, {} as never, push, devices, {} as never);
	const pushes = new PushController(push, devices, lock, store);
	// Every part's own tables are there from the start, so a press is measured by its rows alone.
	push.forget('nobody');
	alerts.firing();
	expect(() => events.act('nobody', 'acknowledge', { id: 'nobody', name: 'nobody' }, NOON)).toThrow(
		NotFoundException,
	);
	return { store, accounts, codes, lock, devices, alerts, push, service, joins, people, events, pushes };
}
type Console = ReturnType<typeof setUp>;

/**
 * A console with Asha on it. Her Mac has its passkey here, and `macs` is its session; `session` is another browser's, so
 * the PIN check before a change has nothing of its own to write down.
 */
function hers() {
	const t = setUp();
	const macs = setUpBy(t.lock, PIN);
	const mac = new SoftAuthenticator(-7, 'localhost', 'http://localhost:4400');
	const { ticket, options } = t.service.addOptions(macs, 'Mac');
	const device = t.service.add(macs, {
		name: 'MacBook Pro',
		proof: 'Touch ID · passkey',
		platform: 'mac',
		pin: PIN,
		passkey: { ticket, credential: mac.register(options.challenge) },
	});
	const session = signIn(t.lock, PIN);
	return { ...t, macs, session, mac, device, req: { headers: { [SESSION_HEADER]: session } } };
}
type Hers = ReturnType<typeof hers>;

const tokenIn = (url: string, name: string) => new URL(url).searchParams.get(name) as string;
/** Rohan, let in by Asha. */
const withRohan = (t: Hers) => {
	const code = t.people.add(t.session, { ...ROHAN, pin: PIN }, null);
	return t.people.join(tokenIn(code.url, 'a'), HIS_PIN).account;
};
const subscription = () => {
	const k = createECDH('prime256v1');
	k.generateKeys();
	return {
		endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(6).toString('hex')}`,
		expirationTime: null,
		keys: { p256dh: k.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
	};
};
const raise = (t: Console, level = 'red') =>
	Number(
		t.store
			.db()
			.prepare(
				"INSERT INTO alerts (rule, subject, level, title, detail, fired_at) VALUES ('disk', 'start-up disk', ?, 'Disk full', '', '2026-12-06T06:00:00.000Z')",
			)
			.run(level).lastInsertRowid,
	);
/** A press that is refused in words: what it counts of the refusal is kept. */
const refused = (run: () => unknown) => () => {
	try {
		run();
	} catch (err) {
		if (err instanceof UnauthorizedException || err instanceof ForbiddenException) return;
		throw err;
	}
	throw new Error('it was not refused');
};

/** What is pressed, each on a console made ready for it. */
const PRESSES: [string, () => Press][] = [
	[
		'the console’s first PIN',
		() => {
			const t = setUp();
			return { ...t, run: () => t.lock.setup(PIN) };
		},
	],
	[
		'the first account’s name',
		() => {
			const t = setUp();
			const session = t.lock.setup(PIN);
			return { ...t, run: () => t.lock.nameFirst(session, ASHA) };
		},
	],
	[
		'a console with one PIN for everybody gets its first account',
		() => {
			const t = setUp();
			const hash = { salt: 's', hash: 'h' };
			t.store
				.db()
				.prepare('INSERT INTO state (id, json) VALUES (1, ?)')
				.run(JSON.stringify({ version: 1, pin: hash, password: hash }));
			const adopt = t.store as unknown as { adoptOldLock: (db: unknown) => void };
			return { ...t, run: () => adopt.adoptOldLock(t.store.db()) };
		},
	],
];
/** The same on Asha's console. */
const HERS: [string, (t: Hers) => () => unknown][] = [
	['signing in', (t) => () => signIn(t.lock, PIN)],
	['a wrong PIN at sign-in', (t) => refused(() => signIn(t.lock, '000000'))],
	['a wrong PIN for a change', (t) => refused(() => t.lock.confirm(t.session, '000000', 'deploy'))],
	[
		'a PIN given for a change after a wrong one',
		(t) => {
			refused(() => t.lock.confirm(t.macs, '000000', 'deploy'))();
			return () => t.lock.confirm(t.macs, PIN, 'deploy');
		},
	],
	[
		'a new PIN after a wrong one',
		(t) => {
			refused(() => t.lock.changePin(t.session, '000000', HIS_PIN))();
			return () => t.lock.changePin(t.session, PIN, HIS_PIN);
		},
	],
	['a password', (t) => () => t.lock.setPassword(t.session, PIN, 'a long password')],
	[
		'a password taken away',
		(t) => {
			t.lock.setPassword(t.session, PIN, 'a long password');
			return () => t.lock.removePassword(t.session, PIN);
		},
	],
	[
		'the way the sign-in opens',
		(t) => {
			t.lock.setPassword(t.session, PIN, 'a long password');
			return () => t.lock.setPreferred(t.session, PIN, 'password');
		},
	],
	['the details of a person', (t) => () => t.people.saveProfile(t.session, { ...ROHAN, pin: PIN })],
	['a photo', (t) => () => t.people.savePhoto(t.session, jpegOf(256, 256).toString('base64'))],
	['the default picture', (t) => () => t.people.defaultPhoto(t.session)],
	[
		'a joining code, in place of an earlier one',
		(t) => {
			t.people.add(t.session, { ...ROHAN, pin: PIN }, null);
			return () => t.people.add(t.session, { ...ROHAN, pin: PIN }, null);
		},
	],
	[
		'someone new joining',
		(t) => {
			const code = t.people.add(t.session, { ...ROHAN, pin: PIN }, null);
			return () => t.people.join(tokenIn(code.url, 'a'), HIS_PIN);
		},
	],
	[
		'a code for a forgotten PIN',
		(t) => {
			const rohan = withRohan(t);
			return () => t.people.reset(t.session, rohan, PIN, null);
		},
	],
	[
		'a PIN chosen with such a code',
		(t) => {
			const code = t.people.reset(t.session, withRohan(t), PIN, null);
			return () => t.people.join(tokenIn(code.url, 'a'), '246802');
		},
	],
	['a code made on the console’s own computer', (t) => () => resetPin(undefined, t.store)],
	[
		'an account removed, with its device and what was pushed there',
		(t) => {
			const rohan = withRohan(t);
			const his = signIn(t.lock, HIS_PIN, ROHAN);
			const { id } = t.service.add(his, {
				name: 'PC',
				proof: 'PIN',
				platform: 'windows',
				pin: HIS_PIN,
				passkey: null,
			});
			t.store
				.db()
				.prepare("INSERT INTO push_sent (tag, device, version, at) VALUES ('alert-1', ?, 'v', 'now')")
				.run(id);
			return () => t.people.remove(t.session, rohan, PIN);
		},
	],
	[
		'a device added',
		(t) => () =>
			t.service.add(t.session, {
				name: 'PC',
				proof: 'PIN',
				platform: 'windows',
				pin: PIN,
				passkey: null,
			}),
	],
	[
		'a sign-in with a passkey',
		(t) => {
			const { ticket, options } = t.service.signInOptions(t.device.id);
			return () => t.service.signIn(ticket, t.mac.assert(options.challenge));
		},
	],
	['a browser that says which device it is', (t) => () => t.service.seen(t.session, t.device.id, PIN)],
	['a device removed', (t) => () => t.service.remove(t.session, t.device.id, PIN)],
	[
		'a device let in by its code',
		(t) => {
			const asked = t.joins.start(t.session, null);
			const token = tokenIn(asked.url, 't');
			const phone = new SoftAuthenticator(-7, 'localhost', 'http://localhost:4400');
			const made = t.joins.options(token, 'iPhone', null);
			t.joins.made(token, {
				name: 'iPhone',
				proof: 'Face ID · passkey',
				platform: 'iphone',
				pin: null,
				passkey: { ticket: made.ticket, credential: phone.register(made.options.challenge) },
			});
			return () => t.joins.approve(t.session, asked.id, PIN);
		},
	],
	[
		'a device refused that signed in with the PIN',
		(t) => {
			const asked = t.joins.start(t.session, null);
			t.joins.made(tokenIn(asked.url, 't'), {
				name: 'PC',
				proof: 'PIN',
				platform: 'windows',
				pin: PIN,
				passkey: null,
			});
			return () => t.joins.refuse(t.session, asked.id);
		},
	],
	[
		'push turned on',
		(t) => () =>
			t.pushes.subscribe({ headers: { [SESSION_HEADER]: t.macs } }, t.device.id, {
				subscription: subscription(),
				mode: 'all',
			}),
	],
	['push set to critical only', (t) => () => t.pushes.mode(t.req, t.device.id, { mode: 'critical', pin: PIN })],
	['push turned off', (t) => () => t.pushes.off(t.req, t.device.id, { pin: PIN })],
	['names on lock screens', (t) => () => t.pushes.wording(t.req, { showNames: true, pin: PIN })],
	[
		'quiet hours',
		(t) => () =>
			t.pushes.quiet(t.req, {
				from: '22:00',
				to: '06:00',
				timeZone: 'Asia/Kolkata',
				off: false,
				pin: PIN,
			}),
	],
	[
		'an alert acknowledged from a notification',
		(t) => {
			const token = t.push.actToken(raise(t), t.device.id);
			return () => t.push.act(token, 'acknowledge');
		},
	],
	[
		'an alert snoozed from a notification',
		(t) => {
			const token = t.push.actToken(raise(t), t.device.id);
			return () => t.push.act(token, 'snooze');
		},
	],
	[
		'a server that does not answer, acknowledged from a notification',
		(t) => {
			t.events.note({ id: 'down-1', kind: 'server-down', where: 'Production', body: 'x', url: '/' }, NOON);
			const token = t.push.actToken('down-1', t.device.id);
			return () => t.push.act(token, 'acknowledge');
		},
	],
	[
		'an alert pushed to a device',
		(t) => {
			t.devices.setPush(t.device.id, subscription(), 'all', '2026-12-01T00:00:00.000Z');
			raise(t);
			return () => t.push.tick(NOON);
		},
	],
	[
		'an alert that ended, cleared from a device',
		(t) => {
			t.devices.setPush(t.device.id, subscription(), 'all', '2026-12-01T00:00:00.000Z');
			const id = raise(t);
			const db = t.store.db();
			t.push.forget(t.device.id);
			db.prepare("INSERT INTO push_sent (tag, device, version, at) VALUES (?, ?, 'v', ?)").run(
				`alert-${id}`,
				t.device.id,
				new Date(NOON).toISOString(),
			);
			db.prepare('UPDATE alerts SET resolved_at = ? WHERE id = ?').run(new Date(NOON).toISOString(), id);
			return () => t.push.tick(NOON);
		},
	],
	[
		'one reading that starts two alerts and ends another',
		(t) => {
			raise(t, 'amber');
			const readings = {
				mac: { disk: { used: 10, total: 100, free: 90 } },
				docker: null,
				helper: true,
				jobs: null,
				projects: [
					{
						id: 'shop',
						name: 'Shop',
						keys: ['a', 'b'].map((id) => ({ id, label: id, state: 'failed', note: '' })),
					},
				],
			} as unknown as Readings;
			return () => t.alerts.evaluate(readings, NOON);
		},
	],
];
for (const [name, ready] of HERS)
	PRESSES.push([
		name,
		() => {
			const t = hers();
			return { ...t, run: ready(t) };
		},
	]);

afterEach(() => {
	vi.unstubAllGlobals();
	delete process.env['CONSOLE_DATA_DIR'];
	delete process.env['CONSOLE_KEYS_FILE'];
});

describe('people, their devices and their pushes: a console stopped in the middle', () => {
	it.each(PRESSES)('keeps all of it or nothing: %s', async (_, press) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(null, { status: 201 })),
		);
		expect(await rowsOf(press)).toBeGreaterThan(1);
	});
});

describe('a device added with the PIN', () => {
	it('is listed once when the button is pressed twice', () => {
		const t = hers();
		const session = signIn(t.lock, PIN);
		const ask = (name = 'PC') =>
			t.service.add(session, { name, proof: 'PIN', platform: 'windows', pin: PIN, passkey: null });
		const first = ask();
		// The same device, used once more.
		expect(ask()).toEqual({
			...first,
			lastUsedAt: expect.any(String) as string,
			lastWhat: 'add a device',
		});
		expect(t.devices.all().map((d) => d.name)).toEqual(['MacBook Pro', 'PC']);
		expect(t.store.auditEntries(null, 9, 'device-added')).toHaveLength(2);
		// Under another name it is another device.
		expect(ask('Laptop').id).not.toBe(first.id);
	});
});
