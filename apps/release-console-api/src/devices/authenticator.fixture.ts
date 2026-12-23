import { type KeyObject, createHash, generateKeyPairSync, sign } from 'node:crypto';

import type { PasskeyAssertion, PasskeyRegistration } from '@saha-textile/release-console-contracts';

/**
 * Test data only (left out of the build): a passkey made in software, so tests run every WebAuthn ceremony the way
 * a phone or laptop would, with ES256, EdDSA or RS256, and can bend any part to see it refused.
 */

type Item = number | string | Uint8Array | Map<number | string, Item>;

/** The few CBOR forms a passkey's data uses: whole numbers, text, bytes and maps (lengths below 65 536). */
export function encodeCbor(value: Item): Buffer {
	const head = (major: number, n: number): Buffer => {
		if (n < 24) return Buffer.from([(major << 5) | n]);
		if (n < 256) return Buffer.from([(major << 5) | 24, n]);
		const b = Buffer.from([(major << 5) | 25, 0, 0]);
		b.writeUInt16BE(n, 1);
		return b;
	};
	if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
	if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
	if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
	return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [encodeCbor(k), encodeCbor(v)])]);
}

const b64u = (b: Uint8Array | string): string => Buffer.from(b).toString('base64url');
const sha256 = (b: Uint8Array | string): Buffer => createHash('sha256').update(b).digest();

export type Alg = -7 | -8 | -257;

/** Parts of a ceremony a test may bend. */
export interface Bend {
	type?: string;
	origin?: string;
	challenge?: string;
	rpId?: string;
	flags?: number;
	counter?: number;
	crossOrigin?: boolean;
	signature?: Buffer;
	rawId?: string;
	clientData?: string;
}

export class SoftAuthenticator {
	readonly credentialId: Buffer;
	private readonly privateKey: KeyObject;
	private readonly publicKey: KeyObject;
	counter = 0;

	constructor(
		readonly alg: Alg = -7,
		readonly rpId = 'localhost',
		readonly origin = 'http://localhost:4400',
		id = Buffer.from(`cred-${alg}-${Math.random()}`),
	) {
		this.credentialId = id;
		const pair =
			alg === -7
				? generateKeyPairSync('ec', { namedCurve: 'P-256' })
				: alg === -8
					? generateKeyPairSync('ed25519')
					: generateKeyPairSync('rsa', { modulusLength: 2048 });
		this.privateKey = pair.privateKey;
		this.publicKey = pair.publicKey;
	}

	get id(): string {
		return b64u(this.credentialId);
	}

	/** The public key as COSE (RFC 9052): the map a passkey hands over when it is made. */
	cose(): Map<number | string, Item> {
		const jwk = this.publicKey.export({ format: 'jwk' });
		const bytes = (v: string | undefined) => Buffer.from(v as string, 'base64url');
		if (this.alg === -7)
			return new Map<number, Item>([
				[1, 2],
				[3, -7],
				[-1, 1],
				[-2, bytes(jwk.x)],
				[-3, bytes(jwk.y)],
			]);
		if (this.alg === -8)
			return new Map<number, Item>([
				[1, 1],
				[3, -8],
				[-1, 6],
				[-2, bytes(jwk.x)],
			]);
		return new Map<number, Item>([
			[1, 3],
			[3, -257],
			[-1, bytes(jwk.n)],
			[-2, bytes(jwk.e)],
		]);
	}

	private clientData(type: string, challenge: string, bend: Bend): Buffer {
		if (bend.clientData !== undefined) return Buffer.from(bend.clientData);
		return Buffer.from(
			JSON.stringify({
				type: bend.type ?? type,
				challenge: bend.challenge ?? challenge,
				origin: bend.origin ?? this.origin,
				...(bend.crossOrigin === undefined ? {} : { crossOrigin: bend.crossOrigin }),
			}),
		);
	}

	private authData(flags: number, counter: number, rpId: string, cose: Map<number | string, Item> | null): Buffer {
		const count = Buffer.alloc(4);
		count.writeUInt32BE(counter);
		const parts = [sha256(rpId), Buffer.from([flags]), count];
		if (cose) {
			const len = Buffer.alloc(2);
			len.writeUInt16BE(this.credentialId.length);
			parts.push(Buffer.alloc(16), len, this.credentialId, encodeCbor(cose));
		}
		return Buffer.concat(parts);
	}

	/** Makes the passkey, answering `navigator.credentials.create()`. Flags: present, verified, has a key. */
	register(challenge: string, bend: Bend = {}, cose: Map<number | string, Item> = this.cose()): PasskeyRegistration {
		const authData = this.authData(bend.flags ?? 0x45, bend.counter ?? this.counter, bend.rpId ?? this.rpId, cose);
		const attestation = encodeCbor(
			new Map<string, Item>([
				['fmt', 'none'],
				['attStmt', new Map()],
				['authData', authData],
			]),
		);
		return {
			id: bend.rawId ?? this.id,
			rawId: bend.rawId ?? this.id,
			type: 'public-key',
			response: {
				clientDataJSON: b64u(this.clientData('webauthn.create', challenge, bend)),
				attestationObject: b64u(attestation),
				transports: ['internal', 'hybrid'],
			},
		};
	}

	/** Signs a challenge, answering `navigator.credentials.get()`; the counter goes up by one each time. */
	assert(challenge: string, bend: Bend = {}): PasskeyAssertion {
		this.counter += 1;
		const authData = this.authData(bend.flags ?? 0x05, bend.counter ?? this.counter, bend.rpId ?? this.rpId, null);
		const clientData = this.clientData('webauthn.get', challenge, bend);
		const signed = Buffer.concat([authData, sha256(clientData)]);
		const signature = bend.signature ?? sign(this.alg === -8 ? null : 'sha256', signed, this.privateKey);
		return {
			id: bend.rawId ?? this.id,
			rawId: bend.rawId ?? this.id,
			type: 'public-key',
			response: {
				clientDataJSON: b64u(clientData),
				authenticatorData: b64u(authData),
				signature: b64u(signature),
				userHandle: null,
			},
		};
	}
}
