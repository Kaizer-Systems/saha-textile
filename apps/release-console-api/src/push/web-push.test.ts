import { createECDH, createPublicKey, verify } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PUSH_KEY_NAMES, deliver, encryptForDevice, makeVapidKeys, vapidAuthorization, vapidKeys } from './web-push.js';

import type { PushSubscriptionJson } from '@saha-textile/release-console-contracts';

/** RFC 8291, Appendix A: the standard's own example, byte for byte. */
const RFC = {
	asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
	uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
	auth: 'BTBZMqHH6r4Tts7J_aSIgg',
	salt: 'DGv6ra1nlYgDCS1FRnbzlw',
	body:
		'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_' +
		'yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};
const subscription: PushSubscriptionJson = {
	endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
	expirationTime: null,
	keys: { p256dh: RFC.uaPublic, auth: RFC.auth },
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('encrypting for one device (RFC 8291)', () => {
	it('matches the standard’s own example exactly', () => {
		const ours = createECDH('prime256v1');
		ours.setPrivateKey(Buffer.from(RFC.asPrivate, 'base64url'));
		const body = encryptForDevice(
			subscription,
			Buffer.from('When I grow up, I want to be a watermelon'),
			Buffer.from(RFC.salt, 'base64url'),
			ours,
		);
		expect(body.toString('base64url')).toBe(RFC.body);
	});

	it('uses a new key and salt for every message, and keeps a message under 4 KB', () => {
		const a = encryptForDevice(subscription, Buffer.from('same'));
		const b = encryptForDevice(subscription, Buffer.from('same'));
		expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
		expect(a.subarray(21, 86).equals(b.subarray(21, 86))).toBe(false);
		expect(() => encryptForDevice(subscription, Buffer.alloc(4000))).toThrow(/under 4 KB/);
	});
});

describe('the console’s push key pair (VAPID)', () => {
	const made = makeVapidKeys();
	const read = (values: Record<string, string>) => (name: string) => values[name] ?? null;
	const all = {
		CONSOLE_PUSH_PUBLIC_KEY: made.publicKey,
		CONSOLE_PUSH_PRIVATE_KEY: made.privateKey,
		CONSOLE_PUSH_SUBJECT: 'mailto:owner@sahatextile.com',
	};

	it('is read from its three names, and refused when any part is missing or wrong', () => {
		expect(PUSH_KEY_NAMES).toEqual(Object.keys(all));
		expect(vapidKeys(read(all))?.publicKey).toBe(made.publicKey);
		expect(vapidKeys(read({ ...all, CONSOLE_PUSH_SUBJECT: 'https://sahatextile.com' }))).not.toBeNull();
		expect(vapidKeys(read({ ...all, CONSOLE_PUSH_SUBJECT: 'owner' }))).toBeNull();
		expect(vapidKeys(read({ ...all, CONSOLE_PUSH_PUBLIC_KEY: '' }))).toBeNull();
		expect(vapidKeys(read({ ...all, CONSOLE_PUSH_PRIVATE_KEY: 'c2hvcnQ' }))).toBeNull();
		expect(
			vapidKeys(read({ ...all, CONSOLE_PUSH_PUBLIC_KEY: Buffer.alloc(65, 3).toString('base64url') })),
		).toBeNull();
		// A point of the right shape that is not on the curve.
		const off = Buffer.alloc(65, 1);
		off[0] = 4;
		expect(vapidKeys(read({ ...all, CONSOLE_PUSH_PUBLIC_KEY: off.toString('base64url') }))).toBeNull();
	});

	it('signs a 12-hour token for the push service, checkable with the public key', () => {
		const keys = vapidKeys(read(all));
		if (!keys) throw new Error('keys');
		const header = vapidAuthorization(keys, 'https://fcm.googleapis.com/fcm/send/abc', Date.UTC(2026, 11, 6));
		const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header) ?? [];
		expect(k).toBe(made.publicKey);
		const [head, claims, signature] = (token as string).split('.');
		expect(JSON.parse(Buffer.from(claims as string, 'base64url').toString())).toEqual({
			aud: 'https://fcm.googleapis.com',
			exp: Date.UTC(2026, 11, 6) / 1000 + 12 * 3600,
			sub: 'mailto:owner@sahatextile.com',
		});
		const point = Buffer.from(made.publicKey, 'base64url');
		const publicKey = createPublicKey({
			key: {
				kty: 'EC',
				crv: 'P-256',
				x: point.subarray(1, 33).toString('base64url'),
				y: point.subarray(33).toString('base64url'),
			},
			format: 'jwk',
		});
		expect(
			verify(
				'sha256',
				Buffer.from(`${head}.${claims}`),
				{ key: publicKey, dsaEncoding: 'ieee-p1363' },
				Buffer.from(signature as string, 'base64url'),
			),
		).toBe(true);
	});

	it('delivers to the push service, and tells a gone address from a failure', async () => {
		const keys = vapidKeys(read(all));
		if (!keys) throw new Error('keys');
		const options = { topic: 'alert-7', urgency: 'high' as const, ttl: 60 };
		const answer = (status: number) => vi.fn(async () => new Response(null, { status }));
		const ok = answer(201);
		expect(await deliver(keys, subscription, { a: 1 }, options, ok)).toBe('sent');
		const [url, init] = ok.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(subscription.endpoint);
		expect(init.headers).toMatchObject({
			'Content-Encoding': 'aes128gcm',
			TTL: '60',
			Urgency: 'high',
			Topic: 'alert-7',
		});
		expect(await deliver(keys, subscription, {}, options, answer(404))).toBe('gone');
		expect(await deliver(keys, subscription, {}, options, answer(410))).toBe('gone');
		expect(await deliver(keys, subscription, {}, options, answer(429))).toBe('failed');
		const down = vi.fn(async () => {
			throw new Error('offline');
		});
		expect(await deliver(keys, subscription, {}, options, down)).toBe('failed');
		vi.stubGlobal('fetch', answer(201));
		expect(await deliver(keys, subscription, {}, options)).toBe('sent');
	});
});
