import { createHash, createPublicKey, type JsonWebKey, type KeyObject, timingSafeEqual, verify } from 'node:crypto';

import { type Cbor, decodeCbor } from './cbor.js';

import type { PasskeyAssertion, PasskeyRegistration } from '@saha-textile/release-console-contracts';

/**
 * Checking passkeys (WebAuthn Level 3) with Node's own crypto: no outside library. The console asks for user
 * verification every time (the device checked the face, finger or screen lock), keeps each passkey's public half
 * and its signature count, and asks for no attestation, so a new passkey is trusted because a signed-in session
 * with a fresh one-time challenge added it.
 */
export class PasskeyError extends Error {}

/** The algorithms offered, best first: ES256, EdDSA (Ed25519) and RS256. */
export const PASSKEY_ALGORITHMS = [-7, -8, -257] as const;

/** CBOR that cannot be read is the passkey's fault, worded like every other refusal. */
function readCbor(bytes: Uint8Array, start = 0): Cbor {
	try {
		return decodeCbor(bytes, start).value;
	} catch {
		throw new PasskeyError('The passkey’s data cannot be read.');
	}
}

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_CREDENTIAL = 0x40;

export const toBase64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
export const fromBase64url = (text: string): Buffer => Buffer.from(text, 'base64url');

/** What the console expects of every ceremony: the page's own address(es) and the domain passkeys belong to. */
export interface RelyingParty {
	origins: readonly string[];
	rpId: string;
}

/**
 * The console's relying party: its page address, `CONSOLE_ORIGIN` (https://console.sahatextile.com on its server,
 * http://localhost:4400 on the Mac), and that address's host name as the passkeys' domain.
 */
export function relyingParty(env: Readonly<Record<string, string | undefined>>): RelyingParty {
	return partyFor(new URL(env['CONSOLE_ORIGIN'] || 'http://localhost:4400').origin);
}

/**
 * One page address as its own relying party: a ceremony asked from that page must come back from it, and its passkey
 * belongs to that page's host. The console has two (its own page and its public address, behind the tunnel on the
 * Mac), and each passkey works only at the one it was made at.
 */
export function partyFor(origin: string): RelyingParty {
	return { origins: [origin], rpId: new URL(origin).hostname };
}

/** The parts of authenticator data the console reads. */
export interface AuthData {
	rpIdHash: Buffer;
	flags: number;
	signCount: number;
	/** Present when a passkey is made: its id and COSE public key. */
	credential: { id: Buffer; publicKey: Map<Cbor, Cbor> } | null;
}

export function parseAuthData(data: Buffer): AuthData {
	if (data.length < 37) throw new PasskeyError('The authenticator data is too short.');
	const flags = data[32] as number;
	const signCount = data.readUInt32BE(33);
	if (!(flags & FLAG_CREDENTIAL)) return { rpIdHash: data.subarray(0, 32), flags, signCount, credential: null };
	// 16 bytes of authenticator model (AAGUID), then the id's length, the id, and the COSE key.
	if (data.length < 55) throw new PasskeyError('The new passkey’s data is too short.');
	const idLength = data.readUInt16BE(53);
	const id = data.subarray(55, 55 + idLength);
	if (id.length !== idLength) throw new PasskeyError('The new passkey’s id is cut short.');
	const value = readCbor(data, 55 + idLength);
	if (!(value instanceof Map)) throw new PasskeyError('The new passkey’s public key is not a COSE key.');
	return { rpIdHash: data.subarray(0, 32), flags, signCount, credential: { id, publicKey: value } };
}

const bytesAt = (key: Map<Cbor, Cbor>, label: number): string => {
	const v = key.get(label);
	if (!(v instanceof Uint8Array)) throw new PasskeyError('The passkey’s public key is missing a part.');
	return toBase64url(v);
};

/** A COSE public key as the key Node verifies with, saved as SPKI (DER, base64url) with its algorithm. */
export function coseKey(key: Map<Cbor, Cbor>): { spki: string; alg: number } {
	const kty = key.get(1);
	const alg = key.get(3);
	let jwk: JsonWebKey;
	if (alg === -7 && kty === 2 && key.get(-1) === 1) {
		jwk = { kty: 'EC', crv: 'P-256', x: bytesAt(key, -2), y: bytesAt(key, -3) };
	} else if (alg === -8 && kty === 1 && key.get(-1) === 6) {
		jwk = { kty: 'OKP', crv: 'Ed25519', x: bytesAt(key, -2) };
	} else if (alg === -257 && kty === 3) {
		jwk = { kty: 'RSA', n: bytesAt(key, -1), e: bytesAt(key, -2) };
	} else {
		throw new PasskeyError('This passkey uses an algorithm the console does not accept.');
	}
	let made: KeyObject;
	try {
		made = createPublicKey({ key: jwk, format: 'jwk' });
	} catch {
		throw new PasskeyError('The passkey’s public key is not a valid key.');
	}
	return { spki: toBase64url(made.export({ type: 'spki', format: 'der' })), alg };
}

const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest();

const sameText = (a: string, b: string): boolean => {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
};

/** The browser's client data: the ceremony's type, its challenge, and the page that asked. */
function checkClientData(
	clientDataJSON: string,
	type: 'webauthn.create' | 'webauthn.get',
	challenge: string,
	rp: RelyingParty,
): Buffer {
	const raw = fromBase64url(clientDataJSON);
	let data: unknown;
	try {
		data = JSON.parse(raw.toString('utf8'));
	} catch {
		throw new PasskeyError('The browser’s client data is not JSON.');
	}
	const d = (data ?? {}) as Record<string, unknown>;
	if (d['type'] !== type) throw new PasskeyError('The browser answered a different kind of request.');
	if (typeof d['challenge'] !== 'string' || !sameText(d['challenge'], challenge))
		throw new PasskeyError('The challenge does not match; ask again.');
	if (typeof d['origin'] !== 'string' || !rp.origins.includes(d['origin']))
		throw new PasskeyError('The passkey was used from another address.');
	if (d['crossOrigin'] === true) throw new PasskeyError('The passkey was used from inside another page.');
	return raw;
}

function checkAuthData(auth: AuthData, rp: RelyingParty): void {
	if (!auth.rpIdHash.equals(sha256(rp.rpId))) throw new PasskeyError('The passkey belongs to another address.');
	if (!(auth.flags & FLAG_USER_PRESENT)) throw new PasskeyError('The device did not see you there.');
	if (!(auth.flags & FLAG_USER_VERIFIED))
		throw new PasskeyError('The device did not check your face, finger or screen lock.');
}

/** A new passkey, checked: its id, public key, algorithm, first signature count and how it travels. */
export interface NewPasskey {
	credentialId: string;
	publicKey: string;
	alg: number;
	signCount: number;
	transports: string[];
}

export function verifyRegistration(credential: PasskeyRegistration, challenge: string, rp: RelyingParty): NewPasskey {
	checkClientData(credential.response.clientDataJSON, 'webauthn.create', challenge, rp);
	const value = readCbor(fromBase64url(credential.response.attestationObject));
	const authData = value instanceof Map ? value.get('authData') : null;
	if (!(authData instanceof Uint8Array)) throw new PasskeyError('The new passkey came without its data.');
	const auth = parseAuthData(Buffer.from(authData));
	checkAuthData(auth, rp);
	if (!auth.credential) throw new PasskeyError('The new passkey came without its public key.');
	const credentialId = toBase64url(auth.credential.id);
	if (credentialId !== credential.rawId || credential.id !== credential.rawId)
		throw new PasskeyError('The new passkey’s id does not match its data.');
	const { spki, alg } = coseKey(auth.credential.publicKey);
	return {
		credentialId,
		publicKey: spki,
		alg,
		signCount: auth.signCount,
		transports: credential.response.transports.slice(0, 8),
	};
}

/** A saved passkey, as the console keeps it. */
export interface SavedPasskey {
	publicKey: string;
	alg: number;
	signCount: number;
}

/**
 * A passkey's signature over a fresh challenge, checked against its saved public half. Answers the new signature
 * count; a count that did not grow (when the device counts at all) means a copied passkey and is refused.
 */
export function verifyAssertion(
	credential: PasskeyAssertion,
	challenge: string,
	rp: RelyingParty,
	saved: SavedPasskey,
): { signCount: number } {
	const clientData = checkClientData(credential.response.clientDataJSON, 'webauthn.get', challenge, rp);
	const authData = fromBase64url(credential.response.authenticatorData);
	const auth = parseAuthData(authData);
	checkAuthData(auth, rp);
	const signed = Buffer.concat([authData, sha256(clientData)]);
	const key = createPublicKey({ key: fromBase64url(saved.publicKey), format: 'der', type: 'spki' });
	const signature = fromBase64url(credential.response.signature);
	let ok: boolean;
	try {
		ok =
			saved.alg === -8
				? verify(null, signed, key, signature)
				: verify('sha256', signed, saved.alg === -7 ? { key, dsaEncoding: 'der' } : key, signature);
	} catch {
		// A signature that is not even well formed (a broken DER sequence) is simply wrong.
		ok = false;
	}
	if (!ok) throw new PasskeyError('The passkey’s signature does not match.');
	if ((auth.signCount !== 0 || saved.signCount !== 0) && auth.signCount <= saved.signCount)
		throw new PasskeyError('This passkey’s counter went backwards: it may have been copied.');
	return { signCount: auth.signCount };
}
