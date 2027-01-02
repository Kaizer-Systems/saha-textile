import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SoftAuthenticator } from './authenticator.fixture.js';
import { DeviceJoins } from './device-joins.js';
import { DevicesStore } from './devices-store.js';
import { DevicesService } from './devices.service.js';
import { AccountsStore } from '../accounts/accounts-store.js';
import { ROHAN, setUpBy, signIn } from '../accounts/person.fixture.js';
import { KeySourceService } from '../keys/key-source.js';
import { LockService, MAX_TRIES } from '../lock/lock.service.js';
import { PublicAddress } from '../server-mode/public-address.js';
import { ConsoleStore } from '../store/console-store.js';

import type { PushService } from '../push/push.service.js';

/** Each device is one person's (brief "Console Sign-in and Access"): Asha's and Rohan's, on one console. */
const PIN = '482913';
const HIS_PIN = '135790';
const phone = { name: 'iPhone 16 Pro', proof: 'Face ID · passkey', platform: 'iphone' as const };

function setUp() {
	const store = new ConsoleStore();
	const accounts = new AccountsStore(store);
	const lock = new LockService(store, accounts);
	const devices = new DevicesStore(store);
	const push = { keys: () => null, deviceAdded: vi.fn(async () => 0), forget: vi.fn() } as unknown as PushService;
	const address = new PublicAddress(new KeySourceService());
	const service = new DevicesService(devices, lock, store, push, address, accounts);
	const joins = new DeviceJoins(devices, service, lock, store, push, address, accounts);
	const asha = setUpBy(lock, PIN);
	const rohan = lock.joined(accounts.insert(ROHAN, null).id, HIS_PIN);
	return { store, accounts, lock, devices, service, joins, asha, rohan };
}
type T = ReturnType<typeof setUp>;
function add(t: T, session: string, pin: string, auth: SoftAuthenticator) {
	const { ticket, options } = t.service.addOptions(session, phone.name);
	return t.service.add(session, { ...phone, pin, passkey: { ticket, credential: auth.register(options.challenge) } });
}

beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-devices-people-'));
	process.env['CONSOLE_ORIGIN'] = 'http://localhost:4400';
});
afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	delete process.env['CONSOLE_ORIGIN'];
});

describe('whose device it is', () => {
	it('signs in the passkey’s own person, whoever was here before, and says whose device it is', () => {
		const t = setUp();
		const his = new SoftAuthenticator();
		const device = add(t, t.rohan, HIS_PIN, his);
		const { ticket, options } = t.service.signInOptions(null);
		const answer = t.service.signIn(ticket, his.assert(options.challenge));
		expect(answer).toMatchObject({ device: device.id, named: true });
		expect(t.lock.whoIs(answer.session)?.name).toBe('Rohan Das');
		expect(t.service.hint(device.id).account).toBe(t.accounts.find('rohan')?.id);
		expect(t.store.auditEntries(null)[0]).toMatchObject({
			action: 'unlock',
			detail: 'Signed in with the passkey of iPhone 16 Pro',
			who: { name: 'Rohan Das' },
		});
	});

	it('approves nobody else’s change, and is nobody else’s browser', () => {
		const t = setUp();
		const his = new SoftAuthenticator();
		const device = add(t, t.rohan, HIS_PIN, his);
		expect(() => t.service.checkOptions(t.asha, device.id)).toThrow(/no passkey of yours/);
		expect(() => t.service.seen(t.asha, device.id, PIN)).toThrow(/No such device of yours/);
		expect(t.service.phonePasskey(t.asha).available).toBe(false);
		// With a phone of her own, his is still refused.
		const hers = new SoftAuthenticator();
		add(t, t.asha, PIN, hers);
		const asked = t.service.phoneCheckOptions(t.asha);
		expect(asked.options.allowCredentials.map((c) => c.id)).toEqual([hers.id]);
		expect(() => t.service.phoneCheck(t.asha, asked.ticket, his.assert(asked.options.challenge))).toThrow(
			/not one of your listed phones/,
		);
	});

	it('refuses his passkey while his account is locked, and hers still signs in', () => {
		const t = setUp();
		const his = new SoftAuthenticator();
		const hers = new SoftAuthenticator();
		add(t, t.rohan, HIS_PIN, his);
		add(t, t.asha, PIN, hers);
		for (let i = 0; i < MAX_TRIES; i++) expect(() => signIn(t.lock, '000000', ROHAN)).toThrow();
		let r = t.service.signInOptions(null);
		expect(() => t.service.signIn(r.ticket, his.assert(r.options.challenge))).toThrow(/too many/);
		r = t.service.signInOptions(null);
		expect(t.service.signIn(r.ticket, hers.assert(r.options.challenge)).named).toBe(true);
	});

	it('knows no passkey of a person who is gone, and ends a join they had asked for', () => {
		const t = setUp();
		const his = new SoftAuthenticator();
		add(t, t.rohan, HIS_PIN, his);
		const join = t.joins.start(t.rohan, null);
		const token = new URL(join.url).searchParams.get('t') as string;
		t.accounts.remove(t.accounts.find('rohan')?.id as string);
		const r = t.service.signInOptions(null);
		expect(() => t.service.signIn(r.ticket, his.assert(r.options.challenge))).toThrow(/not listed/);
		expect(() => t.joins.options(token, 'iPad', null)).toThrow(/has ended/);
		// Their session is nobody's now.
		expect(() => t.joins.start(t.rohan, null)).toThrow(/locked/);
		expect(() => t.service.phonePasskey(t.rohan)).toThrow(/locked/);
	});

	it('gives the devices from before accounts to the first account', () => {
		const t = setUp();
		t.devices.onModuleInit();
		t.store
			.db()
			.exec(
				"UPDATE devices SET account_id = NULL; INSERT INTO devices (id, name, proof, platform, created_at) VALUES ('old', 'Old Mac', 'Console PIN', 'mac', 'x')",
			);
		// The console starts again.
		t.store.onModuleDestroy();
		const store = new ConsoleStore();
		expect(new DevicesStore(store).get('old')?.account).toBe(new AccountsStore(store).find('asha')?.id);
	});
});
