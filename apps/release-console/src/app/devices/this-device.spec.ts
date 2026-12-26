import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThisDevice } from './this-device';
import { ConsoleApi } from '../data/console-api';

import type { Device, DevicesView } from '@saha-textile/release-console-contracts';

const ID = 'd'.repeat(22);
const OPTIONS = {
	challenge: 'AQ',
	rpId: 'localhost',
	timeout: 1,
	userVerification: 'required' as const,
	allowCredentials: [],
};

const device = (over: Partial<Device> = {}): Device => ({
	id: ID,
	name: 'Mac · Safari',
	proof: 'Touch ID · passkey',
	platform: 'mac',
	passkey: true,
	push: { on: false, mode: 'all' },
	createdAt: '2026-12-06T10:00:00.000Z',
	lastUsedAt: null,
	lastWhat: null,
	current: true,
	...over,
});
const view = (devices: Device[]): DevicesView => ({
	devices,
	push: {
		available: false,
		publicKey: null,
		quiet: { from: '23:00', to: '07:00', timeZone: 'Asia/Kolkata' },
		showNames: false,
		pushed: [],
	},
});

function make(api: Record<string, unknown> = {}) {
	const calls = {
		deviceSeen: vi.fn(async () => ({ ok: true })),
		signInOptions: vi.fn(async () => ({ ticket: 't'.repeat(20), options: OPTIONS })),
		passkeySignIn: vi.fn(async () => ({ session: 's'.repeat(40), device: ID })),
		checkOptions: vi.fn(async () => ({ ticket: 't'.repeat(20), options: OPTIONS })),
		passkeyCheck: vi.fn(async () => '123456'),
		addDeviceOptions: vi.fn(async () => ({
			ticket: 'a'.repeat(20),
			options: {
				challenge: 'AQ',
				rp: { id: 'localhost', name: 'Release Console' },
				user: { id: 'AQ', name: 'owner · Mac', displayName: 'Release Console · Mac' },
				pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
				timeout: 1,
				excludeCredentials: [],
				authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
				attestation: 'none',
			},
		})),
		addDevice: vi.fn(async (input: { passkey: unknown }) => device({ passkey: !!input.passkey })),
		...api,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: ConsoleApi, useValue: calls }] });
	return { d: TestBed.inject(ThisDevice), api: calls };
}

const signed = {
	id: 'AQ',
	rawId: new Uint8Array([1]).buffer,
	response: {
		clientDataJSON: new Uint8Array([123, 125]).buffer,
		authenticatorData: new Uint8Array([1]).buffer,
		signature: new Uint8Array([2]).buffer,
		userHandle: null,
		attestationObject: new Uint8Array([3]).buffer,
	},
};

beforeEach(() => {
	localStorage.clear();
	Object.defineProperty(navigator, 'credentials', {
		value: { get: vi.fn(async () => signed), create: vi.fn(async () => signed) },
		configurable: true,
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
});

describe('this device', () => {
	it('remembers which listed device it is, in this browser only, and reads damaged notes as nothing', () => {
		expect(make().d.id()).toBeNull();
		localStorage.setItem('release-console-device', JSON.stringify({ id: ID, passkey: true, word: 'Face ID' }));
		const { d } = make();
		expect([d.id(), d.hasPasskey(), d.word()]).toEqual([ID, true, 'Face ID']);
		d.remember(null);
		expect(localStorage.getItem('release-console-device')).toBeNull();
		expect(d.word()).toBe(d.guess().word);
		localStorage.setItem('release-console-device', JSON.stringify({ id: 7 }));
		expect(make().d.id()).toBeNull();
		localStorage.setItem('release-console-device', '{');
		expect(make().d.id()).toBeNull();
		localStorage.setItem('release-console-device', 'null');
		expect(make().d.id()).toBeNull();
	});

	it('keeps going when the browser blocks its storage', () => {
		const { d } = make();
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		d.remember({ id: ID, passkey: false, word: 'Passkey' });
		expect(d.id()).toBe(ID);
		vi.restoreAllMocks();
	});

	it('reads itself from the browser, as an installed app or a tab', () => {
		const { d } = make();
		vi.stubGlobal('matchMedia', () => ({ matches: true }));
		expect(d.guess().name).toMatch(/app|Dock/);
		vi.stubGlobal('matchMedia', undefined);
		expect(d.guess().name).not.toMatch(/app$/);
		Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
		expect(d.guess().name).toMatch(/app|Dock/);
		Reflect.deleteProperty(navigator, 'standalone');
	});

	it('follows the list: a removed device forgets itself, and a passkey added elsewhere is learned', () => {
		const { d } = make();
		d.sync(view([]));
		d.remember({ id: ID, passkey: false, word: 'Touch ID' });
		d.sync(view([device()]));
		expect(d.hasPasskey()).toBe(true);
		d.sync(view([device()]));
		expect(d.hasPasskey()).toBe(true);
		d.sync(view([]));
		expect(d.id()).toBeNull();
	});

	it('says which it is after a PIN sign-in, and never fails the sign-in for it', async () => {
		const quiet = make({ deviceSeen: vi.fn(async () => Promise.reject(new Error('down'))) });
		await quiet.d.seen('482913');
		expect(quiet.api.deviceSeen).not.toHaveBeenCalled();
		quiet.d.remember({ id: ID, passkey: false, word: 'Passkey' });
		await quiet.d.seen('482913');
		// With the same device check it signed in with (review R5 F12).
		expect(quiet.api.deviceSeen).toHaveBeenCalledWith(ID, '482913');
	});

	it('signs in with its passkey, learning its id when the passkey was another listed one', async () => {
		const { d, api } = make();
		const ticket = await d.signInTicket();
		expect(api.signInOptions).toHaveBeenCalledWith(null);
		expect((await d.signIn(ticket)).session).toBe('s'.repeat(40));
		expect(d.id()).toBe(ID);
		expect((await d.signIn(ticket)).session).toBe('s'.repeat(40));
	});

	it('swaps its passkey for a one-time code to approve a change', async () => {
		const { d, api } = make();
		d.remember({ id: ID, passkey: true, word: 'Touch ID' });
		expect(await d.check(await d.checkTicket())).toBe('123456');
		expect(api.checkOptions).toHaveBeenCalledWith(ID);
	});

	it('learns once whether a listed phone can check it, asks again after a failure, and checks with it', async () => {
		let fail = true;
		const phonePasskey = vi.fn(async () => {
			if (fail) throw new Error('down');
			return { available: true, name: 'iPhone 16 Pro · installed app' };
		});
		const { d, api } = make({
			phonePasskey,
			phoneCheckOptions: vi.fn(async () => ({ ticket: 'p'.repeat(20), options: OPTIONS })),
			phoneCheck: vi.fn(async () => '654321'),
		});
		d.loadPhone();
		d.loadPhone();
		await vi.waitFor(() => expect(phonePasskey).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(d.phone()).toBeNull();
		fail = false;
		d.loadPhone();
		await vi.waitFor(() => expect(d.phone()?.available).toBe(true));
		d.loadPhone();
		expect(phonePasskey).toHaveBeenCalledTimes(2);
		expect(await d.phoneCheck()).toBe('654321');
		expect((api as Record<string, unknown>)['phoneCheck']).toHaveBeenCalledWith(
			'p'.repeat(20),
			expect.objectContaining({ id: 'AQ' }),
		);
	});

	it('adds itself with a new passkey, or as a PIN device when it has no way to check you', async () => {
		const { d, api } = make();
		expect(await d.addTicket('Mac')).toBeNull();
		vi.stubGlobal('PublicKeyCredential', { isUserVerifyingPlatformAuthenticatorAvailable: async () => true });
		const ticket = await d.addTicket('Mac');
		expect(api.addDeviceOptions).toHaveBeenCalledWith('Mac');
		const added = await d.add('Mac · Safari', '123456', ticket as never);
		expect(added.passkey).toBe(true);
		expect(api.addDevice).toHaveBeenLastCalledWith(
			expect.objectContaining({ pin: '123456', passkey: expect.anything() }),
		);
		expect(d.hasPasskey()).toBe(true);
		await d.add('Linux', '123456', null);
		expect(api.addDevice).toHaveBeenLastCalledWith(
			expect.objectContaining({ passkey: null, proof: expect.stringMatching(/Console PIN/) }),
		);
		expect(d.hasPasskey()).toBe(false);
	});
});
