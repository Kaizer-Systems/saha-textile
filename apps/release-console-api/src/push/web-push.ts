import {
	type ECDH,
	type KeyObject,
	createECDH,
	createCipheriv,
	createPrivateKey,
	generateKeyPairSync,
	hkdfSync,
	randomBytes,
	sign,
} from 'node:crypto';

import type { PushSubscriptionJson } from '@saha-textile/release-console-contracts';

/**
 * Standard Web Push with Node's own crypto, no outside library: the message is encrypted for one device only
 * (RFC 8291, `aes128gcm`), and the console proves who sends it with its own key pair (VAPID, RFC 8292), so Apple,
 * Google, Microsoft and Mozilla carry it without reading it.
 */

/** The console's push key pair and contact, from Infisical /tools. */
export interface VapidKeys {
	/** The public half: an uncompressed P-256 point, base64url (the browser's `applicationServerKey`). */
	publicKey: string;
	privateKey: KeyObject;
	/** `mailto:` or `https:`, so a push service can reach whoever runs the console. */
	subject: string;
}

/** Where the push key pair is read: `CONSOLE_PUSH_*`, from the process or the console's key file. */
export const PUSH_KEY_NAMES = ['CONSOLE_PUSH_PUBLIC_KEY', 'CONSOLE_PUSH_PRIVATE_KEY', 'CONSOLE_PUSH_SUBJECT'] as const;

/** The push key pair, or null while any part is missing or not a valid P-256 pair. */
export function vapidKeys(read: (name: string) => string | null): VapidKeys | null {
	const [pub, priv, subject] = PUSH_KEY_NAMES.map(read);
	if (!pub || !priv || !subject || !/^(mailto:|https:\/\/)/.test(subject)) return null;
	const point = Buffer.from(pub, 'base64url');
	const d = Buffer.from(priv, 'base64url');
	if (point.length !== 65 || point[0] !== 4 || d.length !== 32) return null;
	try {
		const privateKey = createPrivateKey({
			key: {
				kty: 'EC',
				crv: 'P-256',
				d: d.toString('base64url'),
				x: point.subarray(1, 33).toString('base64url'),
				y: point.subarray(33).toString('base64url'),
			},
			format: 'jwk',
		});
		return { publicKey: point.toString('base64url'), privateKey, subject };
	} catch {
		return null;
	}
}

/** A new push key pair, for the owner to keep in Infisical /tools (`node -e` in the console's README). */
export function makeVapidKeys(): { publicKey: string; privateKey: string } {
	const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const pub = publicKey.export({ format: 'jwk' });
	const priv = privateKey.export({ format: 'jwk' });
	const point = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(pub.x as string, 'base64url'),
		Buffer.from(pub.y as string, 'base64url'),
	]);
	return { publicKey: point.toString('base64url'), privateKey: priv.d as string };
}

/** The `Authorization` header of one push: a 12-hour ES256 token for that push service, and the public key. */
export function vapidAuthorization(keys: VapidKeys, endpoint: string, now = Date.now()): string {
	const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
	const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
		aud: new URL(endpoint).origin,
		exp: Math.floor(now / 1000) + 12 * 3600,
		sub: keys.subject,
	})}`;
	const signature = sign('sha256', Buffer.from(body), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' });
	return `vapid t=${body}.${signature.toString('base64url')}, k=${keys.publicKey}`;
}

/** Records are at most 4 096 bytes; one record carries every console message. */
const RECORD_SIZE = 4096;

/** A new key pair for each message, so no two messages share a secret. */
function freshKeys(): ECDH {
	const keys = createECDH('prime256v1');
	keys.generateKeys();
	return keys;
}

const expand = (secret: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Buffer =>
	Buffer.from(hkdfSync('sha256', secret, salt, info, length));

/**
 * Encrypts one message for one device (RFC 8291): an ECDH secret with the device's key, mixed with its auth secret,
 * gives the content key and nonce; the body is `salt · record size · our public key · ciphertext`.
 * `salt` and `ours` are given only by tests, to repeat a known encryption.
 */
export function encryptForDevice(
	subscription: PushSubscriptionJson,
	plaintext: Buffer,
	salt: Buffer = randomBytes(16),
	ours: ECDH = freshKeys(),
): Buffer {
	const theirs = Buffer.from(subscription.keys.p256dh, 'base64url');
	const auth = Buffer.from(subscription.keys.auth, 'base64url');
	const ourPublic = ours.getPublicKey();
	const shared = ours.computeSecret(theirs);
	const ikm = expand(shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ourPublic]), 32);
	const key = expand(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
	const nonce = expand(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
	if (plaintext.length + 17 + 86 > RECORD_SIZE) throw new Error('A push message must stay under 4 KB.');
	const cipher = createCipheriv('aes-128-gcm', key, nonce);
	// One record, so its padding delimiter is 2 ("last record").
	const body = Buffer.concat([
		cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
		cipher.final(),
		cipher.getAuthTag(),
	]);
	const head = Buffer.alloc(21);
	salt.copy(head, 0);
	head.writeUInt32BE(RECORD_SIZE, 16);
	head[20] = ourPublic.length;
	return Buffer.concat([head, ourPublic, body]);
}

/** What became of one push: delivered to the push service, the address is gone (drop it), or it failed (retry). */
export type Delivery = 'sent' | 'gone' | 'failed';

export interface PushOptions {
	/** Replaces an undelivered push with the same topic at the push service (RFC 8030): one alert, one message. */
	topic: string;
	urgency: 'very-low' | 'low' | 'normal' | 'high';
	/** Seconds the push service keeps it for a device that is offline. */
	ttl: number;
}

/** Sends one encrypted message to one device's push service. */
export async function deliver(
	keys: VapidKeys,
	subscription: PushSubscriptionJson,
	message: object,
	options: PushOptions,
	send: typeof fetch = fetch,
): Promise<Delivery> {
	try {
		const res = await send(subscription.endpoint, {
			method: 'POST',
			headers: {
				Authorization: vapidAuthorization(keys, subscription.endpoint),
				'Content-Encoding': 'aes128gcm',
				'Content-Type': 'application/octet-stream',
				TTL: String(options.ttl),
				Urgency: options.urgency,
				Topic: options.topic,
			},
			body: new Uint8Array(encryptForDevice(subscription, Buffer.from(JSON.stringify(message)))),
			redirect: 'error',
			signal: AbortSignal.timeout(10_000),
		});
		if (res.ok) return 'sent';
		// 404 and 410: the device dropped this address (push turned off, app removed); it will never work again.
		return res.status === 404 || res.status === 410 ? 'gone' : 'failed';
	} catch {
		return 'failed';
	}
}
