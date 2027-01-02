import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SoftAuthenticator } from './authenticator.fixture.js';
import { DeviceJoinsController } from './device-joins.controller.js';
import { DeviceJoins, JOIN_MINUTES, MAX_WRONG_CODES, tidyCode } from './device-joins.js';
import { DevicesStore } from './devices-store.js';
import { DevicesService } from './devices.service.js';
import { AccountCodes } from '../accounts/account-codes.js';
import { AccountsStore } from '../accounts/accounts-store.js';
import { setUpBy, signIn } from '../accounts/person.fixture.js';
import { KeySourceService } from '../keys/key-source.js';
import { LockService } from '../lock/lock.service.js';
import { PublicAddress } from '../server-mode/public-address.js';
import { ConsoleStore } from '../store/console-store.js';

import type { PushService } from '../push/push.service.js';

const PIN = '482913';
const PUBLIC = 'https://console.sahatextile.com';
const NOW = Date.parse('2026-12-07T04:30:00.000Z');

function setUp(publicUrl: string | null = PUBLIC) {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-joins-'));
	process.env['CONSOLE_KEYS_FILE'] = join(process.env['CONSOLE_DATA_DIR'], 'console.env');
	writeFileSync(process.env['CONSOLE_KEYS_FILE'], publicUrl ? `CONSOLE_PUBLIC_URL=${publicUrl}\n` : '');
	const store = new ConsoleStore();
	const accounts = new AccountsStore(store);
	const lock = new LockService(store, accounts);
	const devices = new DevicesStore(store);
	const push = { keys: vi.fn(() => null), deviceAdded: vi.fn(async () => 1), forget: vi.fn() };
	const address = new PublicAddress(new KeySourceService());
	const service = new DevicesService(devices, lock, store, push as unknown as PushService, address, accounts);
	const joins = new DeviceJoins(devices, service, lock, store, push as unknown as PushService, address, accounts);
	const codes = new AccountCodes(store);
	let now = NOW;
	joins.now = () => now;
	const session = setUpBy(lock, PIN);
	// The asking device: a Mac with its passkey here.
	const mac = new SoftAuthenticator(-7, 'localhost', 'http://localhost:4400');
	const t = service.addOptions(session, 'Mac');
	const asking = service.add(session, {
		name: 'MacBook Pro · Safari, in the Dock',
		proof: 'Touch ID · passkey',
		platform: 'mac',
		pin: PIN,
		passkey: { ticket: t.ticket, credential: mac.register(t.options.challenge) },
	});
	return {
		store,
		lock,
		devices,
		push,
		service,
		joins,
		accounts,
		codes,
		session,
		asking,
		at: (ms: number) => (now = ms),
		controller: new DeviceJoinsController(joins, codes),
	};
}
type T = ReturnType<typeof setUp>;
const tokenOf = (url: string) => new URL(url).searchParams.get('t') as string;
const phone = { name: 'iPhone 16 Pro · installed app', proof: 'Face ID · passkey', platform: 'iphone' as const };

/** The new phone opens the link at the public address and makes its passkey there. */
function makePasskey(t: T, token: string, auth = new SoftAuthenticator(-7, 'console.sahatextile.com', PUBLIC)) {
	const { ticket, options } = t.joins.options(token, phone.name, PUBLIC);
	return t.joins.made(token, {
		...phone,
		pin: null,
		passkey: { ticket, credential: auth.register(options.challenge) },
	});
}

beforeEach(() => vi.useRealTimers());
afterEach(() => {
	delete process.env['CONSOLE_DATA_DIR'];
	delete process.env['CONSOLE_KEYS_FILE'];
});

describe('adding another device by QR code (devices brief 2 · A)', () => {
	it('opens, makes its passkey at the public address, is approved with the asking device’s check, and signs in', () => {
		const t = setUp();
		const started = t.joins.start(t.session, 'http://localhost:4400');
		expect(started.url).toMatch(/^https:\/\/console\.sahatextile\.com\/join\?t=[A-Za-z0-9_-]{43}$/);
		expect(started.code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
		expect(started.expiresAt).toBe(new Date(NOW + JOIN_MINUTES * 60_000).toISOString());
		const token = tokenOf(started.url);
		expect(t.joins.view(t.session, started.id)).toMatchObject({ state: 'waiting', openedAt: null, device: null });
		// The new device opens the link: both screens now show the same code and who asked.
		expect(t.joins.visit(token)).toMatchObject({
			code: started.code,
			askedBy: 'MacBook Pro · Safari, in the Dock',
			state: 'opened',
			session: null,
		});
		expect(t.joins.view(t.session, started.id).openedAt).not.toBeNull();
		expect(makePasskey(t, token).state).toBe('made');
		expect(t.joins.view(t.session, started.id)).toMatchObject({ state: 'made', device: phone });
		expect(() => t.joins.options(token, 'again', PUBLIC)).toThrow(/made already/);
		expect(() => t.joins.made(token, { ...phone, pin: null, passkey: null })).toThrow(/made already/);
		// Nothing is listed before the approval.
		expect(t.devices.all()).toHaveLength(1);
		expect(t.joins.approve(t.session, started.id, PIN).state).toBe('approved');
		// By its name: the list is in the order the devices were made, and the asking Mac's time is today's real one.
		const added = t.devices.all().find((d) => d.name === phone.name);
		expect(added).toMatchObject({ name: phone.name, rpId: 'console.sahatextile.com' });
		expect(t.push.deviceAdded).toHaveBeenCalledWith(expect.objectContaining({ id: added?.id }));
		expect(t.store.auditEntries(null)[0]?.detail).toMatch(/approved by MacBook Pro/);
		// The new device gets its session once: a passkey session of its own device.
		const first = t.joins.visit(token);
		expect(first).toMatchObject({ state: 'approved', device: added?.id });
		expect(t.lock.deviceOf(first.session as string)).toBe(added?.id);
		// Its own passkey proves it (review R5 F12).
		expect(t.lock.provenDeviceOf(first.session as string)).toBe(added?.id);
		expect(() => t.joins.visit(token)).toThrow(/used or has ended/);
	});

	it('refuses a passkey that is listed already', () => {
		const t = setUp();
		const auth = new SoftAuthenticator(-7, 'console.sahatextile.com', PUBLIC);
		const first = t.joins.start(t.session, null);
		makePasskey(t, tokenOf(first.url), auth);
		t.joins.approve(t.session, first.id, PIN);
		expect(() => makePasskey(t, tokenOf(t.joins.start(t.session, null).url), auth)).toThrow(/listed already/);
	});

	it('lets a device without a camera type the code, and a device without a passkey join with the PIN', () => {
		const t = setUp(null);
		const started = t.joins.start(t.session, 'http://localhost:4400');
		expect(started.url.startsWith('http://localhost:4400/join?t=')).toBe(true);
		// Asked with no page address at all: the console's own page.
		expect(t.joins.start(t.session, null).url.startsWith('http://localhost:4400/join?t=')).toBe(true);
		const typed = started.code.toLowerCase().replace('-', ' ');
		expect(tidyCode(typed)).toBe(started.code);
		expect(tidyCode('ab')).toBe('AB');
		const { token } = t.controller.code({ code: typed });
		expect(token).toBe(tokenOf(started.url));
		const linux = { name: 'Linux desktop · Chrome', proof: 'Console PIN', platform: 'linux' as const };
		expect(() => t.joins.made(token, { ...linux, pin: null, passkey: null })).toThrow(/Make a passkey/);
		expect(() => t.joins.made(token, { ...linux, pin: '000000', passkey: null })).toThrow();
		expect(t.joins.made(token, { ...linux, pin: PIN, passkey: null }).state).toBe('made');
		t.joins.approve(t.session, started.id, PIN);
		const answer = t.joins.visit(token);
		expect(t.devices.get(answer.device as string)).toMatchObject({ credentialId: null, rpId: null });
		expect(t.lock.deviceOf(answer.session as string)).toBe(answer.device);
		// Joined with the PIN only: said, not proven (review R5 F12).
		expect(t.lock.provenDeviceOf(answer.session as string)).toBeNull();
	});

	it('refuses: nothing is listed, and a PIN session it opened ends', () => {
		const t = setUp();
		const started = t.joins.start(t.session, null);
		const token = tokenOf(started.url);
		t.joins.made(token, { name: 'Linux', proof: 'Console PIN', platform: 'linux', pin: PIN, passkey: null });
		expect(t.joins.refuse(t.session, started.id).state).toBe('refused');
		expect(t.devices.all()).toHaveLength(1);
		expect(t.joins.visit(token)).toMatchObject({ state: 'refused', session: null });
		expect(() => t.joins.approve(t.session, started.id, PIN)).toThrow(/not made its passkey/);
		expect(t.store.auditEntries(null, 2).map((e) => e.action)).toEqual(['lock', 'device-refused']);
		// One refused before anything was made; one approved cannot be refused.
		const other = t.joins.start(t.session, null);
		expect(t.joins.refuse(t.session, other.id).device).toBeNull();
		const third = t.joins.start(t.session, null);
		makePasskey(t, tokenOf(third.url));
		t.joins.approve(t.session, third.id, PIN);
		expect(() => t.joins.refuse(t.session, third.id)).toThrow(/added already/);
	});

	it('ends after 5 minutes, works for its own session only, and ends every join after 10 wrong codes', () => {
		const t = setUp();
		const started = t.joins.start(t.session, null);
		const token = tokenOf(started.url);
		const other = t.lock.open('pin', null, t.lock.accountOf(t.session)?.id as string);
		expect(() => t.joins.view(other, started.id)).toThrow(/No such request/);
		expect(() => t.joins.approve(t.session, started.id, PIN)).toThrow(/not made its passkey/);
		t.at(NOW + JOIN_MINUTES * 60_000 + 1);
		expect(t.joins.view(t.session, started.id).state).toBe('expired');
		expect(t.joins.visit(token).state).toBe('expired');
		expect(() => t.joins.options(token, 'x', PUBLIC)).toThrow(/has ended/);
		expect(() => t.joins.byCode(started.code)).toThrow(/No request has this code/);
		// A minute after its end it is forgotten.
		t.at(NOW + (JOIN_MINUTES + 2) * 60_000);
		expect(() => t.joins.visit(token)).toThrow(/used or has ended/);
		const fresh = t.joins.start(t.session, null);
		// One wrong code counted already (the ended one); eight more stay under ten.
		for (let i = 0; i < MAX_WRONG_CODES - 2; i++) expect(() => t.joins.byCode('ZZZ-ZZZ')).toThrow();
		// A right code resets the count; ten wrong in a row end every open join.
		expect(t.joins.byCode(fresh.code).token).toBe(tokenOf(fresh.url));
		for (let i = 0; i < MAX_WRONG_CODES; i++) expect(() => t.joins.byCode('ZZZ-ZZZ')).toThrow();
		expect(() => t.joins.visit(tokenOf(fresh.url))).toThrow(/used or has ended/);
		// A session on a device that is not listed asks unnamed, and the log calls it "a signed-in device".
		const pinOnly = signIn(t.lock, PIN);
		const unnamed = t.joins.start(pinOnly, null);
		expect(t.joins.visit(tokenOf(unnamed.url)).askedBy).toBeNull();
		makePasskey(t, tokenOf(unnamed.url));
		t.joins.approve(pinOnly, unnamed.id, PIN);
		expect(t.store.auditEntries(null)[0]?.detail).toMatch(/approved by a signed-in device with its code$/);
	});

	it('takes each request through the shared contracts', () => {
		const t = setUp();
		const req = { headers: { 'x-console-session': t.session, origin: 'http://localhost:4400' } };
		const started = t.controller.start(req);
		const token = tokenOf(started.url);
		expect(t.controller.view(req, started.id).state).toBe('waiting');
		expect(t.controller.visit(token).state).toBe('opened');
		expect(() => t.controller.visit('short')).toThrow();
		const auth = new SoftAuthenticator(-7, 'console.sahatextile.com', PUBLIC);
		const options = t.controller.options({ headers: { origin: PUBLIC } }, token, { name: phone.name });
		t.controller.made(token, {
			...phone,
			pin: null,
			passkey: { ticket: options.ticket, credential: auth.register(options.options.challenge) },
		});
		expect(t.controller.approve(req, started.id, { pin: PIN }).state).toBe('approved');
		const again = t.controller.start(req);
		expect(t.controller.refuse(req, again.id).state).toBe('refused');
		expect(() => t.controller.view(req, 'bad')).toThrow(/request id/);
	});
});
