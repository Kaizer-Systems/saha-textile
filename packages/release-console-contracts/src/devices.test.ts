import { describe, expect, it } from 'vitest';

import {
	addDeviceSchema,
	devicesViewSchema,
	isPushService,
	passkeyAssertionSchema,
	pushSubscriptionSchema,
	signInHintSchema,
} from './index.js';
import { pushMessageSchema } from './push-message.js';

const P256DH = 'B'.repeat(87);
const AUTH = 'a'.repeat(22);

describe('push addresses', () => {
	it('are only the browsers’ own push services, over https on the usual port', () => {
		expect(isPushService('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
		expect(isPushService('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
		expect(isPushService('https://web.push.apple.com/QGx')).toBe(true);
		expect(isPushService('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true);
		expect(isPushService('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
		expect(isPushService('https://fcm.googleapis.com:8443/x')).toBe(false);
		expect(isPushService('https://fcm.googleapis.com.evil.test/x')).toBe(false);
		expect(isPushService('https://push.apple.com.evil.test/x')).toBe(false);
		expect(isPushService('https://127.0.0.1/x')).toBe(false);
		expect(isPushService('not a url')).toBe(false);
	});

	it('take a subscription with its keys, and refuse one aimed elsewhere', () => {
		const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: P256DH, auth: AUTH } };
		expect(pushSubscriptionSchema.parse(sub)).toEqual({ ...sub, expirationTime: null });
		expect(pushSubscriptionSchema.safeParse({ ...sub, endpoint: 'https://169.254.169.254/' }).success).toBe(false);
	});
});

describe('devices', () => {
	it('add with a passkey or with none, and carry their device check', () => {
		const base = { name: 'iPhone · installed app', proof: 'Face ID · passkey', platform: 'iphone', pin: '123456' };
		expect(addDeviceSchema.parse({ ...base, passkey: null }).passkey).toBeNull();
		expect(addDeviceSchema.safeParse({ ...base, platform: 'toaster', passkey: null }).success).toBe(false);
	});

	it('read a passkey’s answer, with or without its user handle', () => {
		const answer = {
			id: 'abc',
			rawId: 'abc',
			type: 'public-key',
			response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' },
		};
		expect(passkeyAssertionSchema.parse(answer).response.userHandle).toBeNull();
		expect(passkeyAssertionSchema.safeParse({ ...answer, type: 'password' }).success).toBe(false);
	});

	it('list devices with the push settings, and hint the lock screen', () => {
		const view = {
			devices: [
				{
					id: 'd'.repeat(22),
					name: 'Ubuntu desktop · Chrome',
					proof: 'Console PIN (no fingerprint offered to websites)',
					platform: 'linux',
					passkey: false,
					push: { on: true, mode: 'all' },
					createdAt: '2026-12-06T10:00:00.000Z',
					lastUsedAt: null,
					lastWhat: null,
					current: false,
				},
			],
			push: {
				available: false,
				publicKey: null,
				quiet: { from: '23:00', to: '07:00', timeZone: 'Asia/Kolkata' },
				showNames: false,
			},
		};
		expect(devicesViewSchema.parse(view)).toEqual(view);
		expect(
			devicesViewSchema.safeParse({
				...view,
				push: { ...view.push, quiet: { ...view.push.quiet, from: '24:00' } },
			}).success,
		).toBe(false);
		expect(
			signInHintSchema.parse({ passkey: false, name: null, proof: null, platform: null, lastSignIn: null }),
		).toMatchObject({ passkey: false });
	});

	it('word a push as one notification per alert', () => {
		const message = {
			v: 1,
			kind: 'show',
			tag: 'alert-1042',
			title: 'Production · warning',
			body: 'A container is near its memory limit.',
			level: 'warning',
			url: '/p/saha-textile/r/saha-textile/alerts?alert=1042',
			actions: ['acknowledge', 'open', 'snooze'],
			token: null,
			badge: 1,
		};
		expect(pushMessageSchema.parse(message).quiet).toBe(false);
		expect(pushMessageSchema.safeParse({ ...message, url: 'https://evil.test/' }).success).toBe(false);
	});
});
