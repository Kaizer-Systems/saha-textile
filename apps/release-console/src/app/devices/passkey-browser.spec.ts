import { describe, expect, it, vi } from 'vitest';

import {
	createPasskey,
	creationOptions,
	fromBase64url,
	getPasskey,
	guessDevice,
	hasPlatformPasskey,
	passkeyRefusal,
	proofWords,
	requestOptions,
	toBase64url,
} from './passkey-browser';

import type { PasskeyCreationOptions, PasskeyRequestOptions } from '@saha-textile/release-console-contracts';

const bytes = (text: string) => new TextEncoder().encode(text).buffer;

const CREATE: PasskeyCreationOptions = {
	challenge: toBase64url(new Uint8Array([1, 2, 3])),
	rp: { id: 'localhost', name: 'Release Console' },
	user: { id: toBase64url(new Uint8Array([9, 9])), name: 'owner · iPhone', displayName: 'Release Console · iPhone' },
	pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
	timeout: 120_000,
	excludeCredentials: [{ type: 'public-key', id: 'AQI', transports: ['internal'] }],
	authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
	attestation: 'none',
};
const GET: PasskeyRequestOptions = {
	challenge: 'AQID',
	rpId: 'localhost',
	timeout: 120_000,
	userVerification: 'required',
	allowCredentials: [{ type: 'public-key', id: 'AQI' }],
};

describe('base64url', () => {
	it('turns bytes into text and back, without padding, for every length', () => {
		for (const n of [0, 1, 2, 3, 4, 31, 32]) {
			const b = Uint8Array.from({ length: n }, (_, i) => (i * 67 + 251) % 256);
			const text = toBase64url(b);
			expect(text).toMatch(/^[A-Za-z0-9_-]*$/);
			expect([...fromBase64url(text)]).toEqual([...b]);
		}
		expect(toBase64url(new Uint8Array([251, 255]).buffer)).toBe('-_8');
	});
});

describe('the console’s options for the browser', () => {
	it('become the binary options navigator.credentials takes', () => {
		const c = creationOptions(CREATE);
		expect([...new Uint8Array(c.challenge as ArrayBuffer)]).toEqual([1, 2, 3]);
		expect(c.excludeCredentials?.[0]).toMatchObject({ type: 'public-key', transports: ['internal'] });
		const r = requestOptions(GET);
		expect(r.allowCredentials?.[0]).not.toHaveProperty('transports');
		expect(r).toMatchObject({ rpId: 'localhost', userVerification: 'required' });
	});

	it('come back as JSON from a new passkey and a signature', async () => {
		const made = {
			id: 'AQI',
			rawId: new Uint8Array([1, 2]).buffer,
			response: {
				clientDataJSON: bytes('{}'),
				attestationObject: bytes('att'),
				getTransports: () => ['internal', 'hybrid'],
			},
		};
		const create = vi.fn(async () => made as unknown as Credential);
		expect(await createPasskey(CREATE, { create })).toEqual({
			id: 'AQI',
			rawId: 'AQI',
			type: 'public-key',
			response: { clientDataJSON: 'e30', attestationObject: 'YXR0', transports: ['internal', 'hybrid'] },
		});
		const old = { ...made, response: { clientDataJSON: bytes('{}'), attestationObject: bytes('att') } };
		expect(
			(await createPasskey(CREATE, { create: async () => old as unknown as Credential })).response.transports,
		).toEqual([]);
		await expect(createPasskey(CREATE, { create: async () => null })).rejects.toThrow(/did not answer/);
		const signed = {
			id: 'AQI',
			rawId: new Uint8Array([1, 2]).buffer,
			response: {
				clientDataJSON: bytes('{}'),
				authenticatorData: bytes('ad'),
				signature: bytes('sg'),
				userHandle: bytes('u'),
			},
		};
		expect((await getPasskey(GET, { get: async () => signed as unknown as Credential })).response).toEqual({
			clientDataJSON: 'e30',
			authenticatorData: 'YWQ',
			signature: 'c2c',
			userHandle: 'dQ',
		});
		const noHandle = { ...signed, response: { ...signed.response, userHandle: null } };
		expect(
			(await getPasskey(GET, { get: async () => noHandle as unknown as Credential })).response.userHandle,
		).toBeNull();
		await expect(getPasskey(GET, { get: async () => null })).rejects.toThrow(/did not answer/);
	});

	it('use the browser’s own credentials by default', async () => {
		const create = vi.fn(async () => null);
		const get = vi.fn(async () => null);
		Object.defineProperty(navigator, 'credentials', { value: { create, get }, configurable: true });
		await expect(createPasskey(CREATE)).rejects.toThrow();
		await expect(getPasskey(GET)).rejects.toThrow();
		expect(create).toHaveBeenCalled();
		expect(get).toHaveBeenCalled();
	});
});

describe('words for a refusal', () => {
	it('say what happened in plain words', () => {
		expect(passkeyRefusal(new DOMException('x', 'NotAllowedError'))).toMatch(/cancelled or timed out/);
		expect(passkeyRefusal(new DOMException('x', 'InvalidStateError'))).toMatch(/already/);
		expect(passkeyRefusal(new DOMException('x', 'SecurityError'))).toMatch(/own address/);
		expect(passkeyRefusal(new Error('Wrong PIN or password.'))).toBe('Wrong PIN or password.');
		expect(passkeyRefusal(new Error(''))).toBe('The passkey did not answer.');
		expect(passkeyRefusal('odd')).toBe('The passkey did not answer.');
	});
});

describe('this device', () => {
	it('knows whether it can check its owner itself', async () => {
		const yes = { PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => true } };
		expect(await hasPlatformPasskey(yes)).toBe(true);
		expect(await hasPlatformPasskey({})).toBe(false);
		const broken = {
			PublicKeyCredential: {
				isUserVerifyingPlatformAuthenticatorAvailable: async () => {
					throw new Error('no');
				},
			},
		};
		expect(await hasPlatformPasskey(broken)).toBe(false);
		expect(await hasPlatformPasskey()).toBe(false);
	});

	it('is named as D2.8 names devices, with its way of checking you', () => {
		const ua = {
			iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1',
			ipad: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1',
			mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
			android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
			windows:
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0',
			linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
			other: 'Mozilla/5.0 (PlayStation) Odd/1.0',
		};
		expect(guessDevice(ua.iphone, true)).toEqual({
			name: 'iPhone · installed app',
			platform: 'iphone',
			word: 'Face ID',
		});
		expect(guessDevice(ua.iphone, false).name).toBe('iPhone · Safari');
		expect(guessDevice(ua.ipad, true)).toMatchObject({
			name: 'iPad · installed app',
			platform: 'ipad',
			word: 'Touch ID',
		});
		expect(guessDevice(ua.mac, false, 5)).toMatchObject({ name: 'iPad · Safari', platform: 'ipad' });
		expect(guessDevice(ua.mac, true)).toEqual({
			name: 'Mac · Safari, in the Dock',
			platform: 'mac',
			word: 'Touch ID',
		});
		expect(guessDevice(ua.mac, false).name).toBe('Mac · Safari');
		expect(guessDevice(ua.android, true, 5, 'Pixel 9')).toEqual({
			name: 'Pixel 9 · Chrome app',
			platform: 'android',
			word: 'Fingerprint',
		});
		expect(guessDevice(ua.android, false).name).toBe('Android phone · Chrome');
		expect(guessDevice(ua.windows, true)).toEqual({
			name: 'Windows PC · Edge app',
			platform: 'windows',
			word: 'Windows Hello',
		});
		expect(guessDevice(ua.linux, false)).toEqual({
			name: 'Linux desktop · Firefox',
			platform: 'linux',
			word: 'Passkey',
		});
		expect(guessDevice(ua.other, false)).toEqual({
			name: 'This device · browser',
			platform: 'other',
			word: 'Passkey',
		});
	});

	it('words its proof: its passkey, or the console PIN', () => {
		expect(proofWords({ name: 'x', platform: 'iphone', word: 'Face ID' }, true)).toBe('Face ID · passkey');
		expect(proofWords({ name: 'x', platform: 'linux', word: 'Passkey' }, false)).toBe(
			'Console PIN (no fingerprint offered to websites)',
		);
		expect(proofWords({ name: 'x', platform: 'windows', word: 'Windows Hello' }, false)).toBe('Console PIN');
	});
});
