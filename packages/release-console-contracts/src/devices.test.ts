import { describe, expect, it } from 'vitest';

import {
	addDeviceSchema,
	devicesViewSchema,
	isPushService,
	passkeyAssertionSchema,
	pushSubscriptionSchema,
	signInHintSchema,
	joinApproveSchema,
	joinCodeSchema,
	joinCodeTextSchema,
	joinMadeSchema,
	joinPublicSchema,
	joinStartedSchema,
	joinTokenSchema,
	joinViewSchema,
	phonePasskeySchema,
	quietHoursChangeSchema,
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
				pushed: [{ level: 'critical' as const, items: ['deploy failed'] }],
			},
		};
		expect(devicesViewSchema.parse(view)).toEqual(view);
		// An answer from before the list came says nothing is listed.
		expect(devicesViewSchema.parse({ ...view, push: { ...view.push, pushed: undefined } }).push.pushed).toEqual([]);
		expect(
			devicesViewSchema.safeParse({
				...view,
				push: { ...view.push, quiet: { ...view.push.quiet, from: '24:00' } },
			}).success,
		).toBe(false);
		expect(
			signInHintSchema.parse({
				passkey: false,
				name: null,
				proof: null,
				platform: null,
				lastSignIn: null,
				account: null,
			}),
		).toMatchObject({ passkey: false });
	});

	it('carry a request to add another device, quiet hours, and a phone’s passkey (devices brief 2)', () => {
		expect(
			joinStartedSchema.safeParse({ id: 'i'.repeat(22), code: 'K7Q-2MX', url: 'x', expiresAt: 'y' }).success,
		).toBe(true);
		expect(joinCodeTextSchema.safeParse('K7Q-2M0').success).toBe(false);
		expect(
			joinViewSchema.parse({
				id: 'i',
				code: 'K7Q-2MX',
				state: 'made',
				expiresAt: 'y',
				openedAt: 'a',
				madeAt: 'b',
				device: { name: 'iPhone', proof: 'Face ID · passkey', platform: 'iphone' },
			}).device?.platform,
		).toBe('iphone');
		expect(
			joinPublicSchema.parse({
				code: 'K7Q-2MX',
				askedBy: 'Mac',
				state: 'approved',
				expiresAt: 'y',
				session: 's'.repeat(64),
				device: 'd'.repeat(22),
			}).state,
		).toBe('approved');
		expect(
			joinPublicSchema.parse({
				code: 'K7Q-2MX',
				askedBy: null,
				state: 'opened',
				expiresAt: 'y',
				session: null,
				device: null,
			}).askedBy,
		).toBeNull();
		expect(joinCodeSchema.parse({ code: ' k7q 2mx ' }).code).toBe('k7q 2mx');
		expect(joinTokenSchema.safeParse({ token: 'short' }).success).toBe(false);
		expect(
			joinMadeSchema.parse({
				name: 'Linux',
				proof: 'Console PIN',
				platform: 'linux',
				passkey: null,
				pin: '135790',
			}).pin,
		).toBe('135790');
		expect(joinApproveSchema.safeParse({ pin: '1' }).success).toBe(false);
		expect(
			quietHoursChangeSchema.parse({
				from: '23:00',
				to: '07:00',
				timeZone: 'Asia/Kolkata',
				off: true,
				pin: '135790',
			}).off,
		).toBe(true);
		expect(phonePasskeySchema.parse({ available: true, name: 'iPhone' }).available).toBe(true);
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
