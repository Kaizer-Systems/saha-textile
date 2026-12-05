import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { type Alg, SoftAuthenticator, encodeCbor } from './authenticator.fixture.js';
import { CborError, decodeCbor } from './cbor.js';
import { coseKey, parseAuthData, relyingParty, verifyAssertion, verifyRegistration } from './webauthn.js';

const RP = { origins: ['http://localhost:4400'], rpId: 'localhost' };
const CHALLENGE = Buffer.from('a fresh challenge of 32 bytes!!!').toString('base64url');

describe('CBOR', () => {
	it('reads numbers of every size, text, bytes, maps, arrays, tags and the simple values', () => {
		const bytes = new Uint8Array([
			0x8b, // an array of 11
			0x17, // 23
			0x18,
			0xff, // 255
			0x19,
			0x01,
			0x00, // 256
			0x1a,
			0x00,
			0x01,
			0x00,
			0x00, // 65 536
			0x1b,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			1, // 1 in 8 bytes
			0x38,
			0x63, // -100
			0x62,
			0x68,
			0x69, // "hi"
			0xc2,
			0x41,
			0x07, // tag 2 around h'07'
			0xa1,
			0x01,
			0xf5, // { 1: true }
			0xf4, // false
			0x82,
			0xf6,
			0xf7, // [null, undefined]
		]);
		const { value, end } = decodeCbor(bytes);
		expect(end).toBe(bytes.length);
		expect(value).toEqual([
			23,
			255,
			256,
			65_536,
			1,
			-100,
			'hi',
			new Uint8Array([7]),
			new Map([[1, true]]),
			false,
			[null, undefined],
		]);
	});

	it('refuses what WebAuthn never uses, and data that ends early or nests too deep', () => {
		const refused = (bytes: number[], words: RegExp) => expect(() => decodeCbor(Buffer.from(bytes))).toThrow(words);
		refused([0x5f], /Indefinite/);
		refused([0x1c], /Indefinite or reserved/);
		refused([0xf9, 0, 0], /Floating-point/);
		refused([0x1b, 0x00, 0x20, 0, 0, 0, 0, 0, 0], /too large/);
		refused([0x42, 0x01], /ends early/);
		refused([0x63, 0x61], /ends early/);
		refused([0x85, 0x01], /ends early/);
		refused([0xa3, 0x01], /ends early/);
		refused([], /ends early/);
		refused(Array<number>(20).fill(0x81), /nests too deeply/);
		expect(() => decodeCbor(Buffer.from([0x61, 0xff]))).toThrow(TypeError);
		expect(new CborError('x')).toBeInstanceOf(Error);
	});
});

describe('the relying party', () => {
	it('is the console’s own address, or the Mac’s default', () => {
		expect(relyingParty({ CONSOLE_ORIGIN: 'https://console.sahatextile.com/' })).toEqual({
			origins: ['https://console.sahatextile.com'],
			rpId: 'console.sahatextile.com',
		});
		expect(relyingParty({})).toEqual({ origins: ['http://localhost:4400'], rpId: 'localhost' });
		expect(relyingParty({ CONSOLE_ORIGIN: '' }).rpId).toBe('localhost');
	});
});

describe('passkeys', () => {
	it.each<Alg>([-7, -8, -257])('are made and then sign in with algorithm %i', (alg) => {
		const device = new SoftAuthenticator(alg);
		const made = verifyRegistration(device.register(CHALLENGE), CHALLENGE, RP);
		expect(made).toMatchObject({ credentialId: device.id, alg, signCount: 0, transports: ['internal', 'hybrid'] });
		const saved = { publicKey: made.publicKey, alg: made.alg, signCount: made.signCount };
		expect(verifyAssertion(device.assert(CHALLENGE), CHALLENGE, RP, saved)).toEqual({ signCount: 1 });
	});

	it('accepts a device that never counts (Apple’s synced passkeys stay at 0)', () => {
		const device = new SoftAuthenticator();
		const made = verifyRegistration(device.register(CHALLENGE), CHALLENGE, RP);
		const saved = { publicKey: made.publicKey, alg: made.alg, signCount: 0 };
		expect(verifyAssertion(device.assert(CHALLENGE, { counter: 0 }), CHALLENGE, RP, saved)).toEqual({
			signCount: 0,
		});
	});

	it('refuses a new passkey made for another page, challenge, kind or domain, or without the face or finger', () => {
		const device = new SoftAuthenticator();
		const refused = (bend: Parameters<SoftAuthenticator['register']>[1], words: RegExp) =>
			expect(() => verifyRegistration(device.register(CHALLENGE, bend), CHALLENGE, RP)).toThrow(words);
		refused({ type: 'webauthn.get' }, /different kind/);
		refused({ challenge: 'other' }, /challenge does not match/);
		refused({ origin: 'https://evil.test' }, /another address/);
		refused({ crossOrigin: true }, /inside another page/);
		refused({ clientData: 'not json' }, /not JSON/);
		refused({ clientData: 'null' }, /different kind/);
		refused({ clientData: '{"type":"webauthn.create","challenge":1}' }, /challenge does not match/);
		refused({ rpId: 'evil.test' }, /belongs to another address/);
		refused({ flags: 0x44 }, /did not see you/);
		refused({ flags: 0x41 }, /did not check your face/);
		refused({ flags: 0x05 }, /without its public key/);
		refused({ rawId: 'b3RoZXI' }, /id does not match/);
		const ok = device.register(CHALLENGE);
		expect(() => verifyRegistration({ ...ok, id: 'other' }, CHALLENGE, RP)).toThrow(/id does not match/);
		expect(() =>
			verifyRegistration(
				{ ...ok, response: { ...ok.response, attestationObject: encodeCbor(7).toString('base64url') } },
				CHALLENGE,
				RP,
			),
		).toThrow(/without its data/);
		expect(() =>
			verifyRegistration(
				{
					...ok,
					response: {
						...ok.response,
						attestationObject: encodeCbor(new Map([['authData', 'text']])).toString('base64url'),
					},
				},
				CHALLENGE,
				RP,
			),
		).toThrow(/without its data/);
		expect(crossOriginFalse(device)).toMatchObject({ alg: -7 });
	});

	it('reads authenticator data strictly', () => {
		expect(() => parseAuthData(Buffer.alloc(10))).toThrow(/too short/);
		const head = Buffer.concat([Buffer.alloc(32), Buffer.from([0x45]), Buffer.alloc(4)]);
		expect(() => parseAuthData(head)).toThrow(/data is too short/);
		const cut = Buffer.concat([head, Buffer.alloc(16), Buffer.from([0, 9]), Buffer.from('abc')]);
		expect(() => parseAuthData(cut)).toThrow(/cut short/);
		const notMap = Buffer.concat([head, Buffer.alloc(16), Buffer.from([0, 1]), Buffer.from('a'), encodeCbor(3)]);
		expect(() => parseAuthData(notMap)).toThrow(/not a COSE key/);
		const unreadable = Buffer.concat([
			head,
			Buffer.alloc(16),
			Buffer.from([0, 1]),
			Buffer.from('a'),
			Buffer.from([0x5f]),
		]);
		expect(() => parseAuthData(unreadable)).toThrow(/cannot be read/);
	});

	it('takes only ES256 on P-256, Ed25519 and RS256 keys that are whole', () => {
		const ec = new SoftAuthenticator(-7).cose();
		expect(() => coseKey(new Map([...ec, [3, -35]]))).toThrow(/does not accept/);
		expect(() => coseKey(new Map([...ec, [-1, 2]]))).toThrow(/does not accept/);
		expect(() => coseKey(new Map([...new SoftAuthenticator(-8).cose(), [-1, 5]]))).toThrow(/does not accept/);
		expect(() => coseKey(new Map([...new SoftAuthenticator(-257).cose(), [1, 2]]))).toThrow(/does not accept/);
		expect(() => coseKey(new Map([...ec, [-3, 'text']]))).toThrow(/missing a part/);
		expect(() => coseKey(new Map([...ec, [-2, new Uint8Array(32)], [-3, new Uint8Array(32)]]))).toThrow(
			/not a valid key/,
		);
	});

	it('refuses a signature that is wrong, malformed, from another page, or whose counter went back', () => {
		const device = new SoftAuthenticator();
		const made = verifyRegistration(device.register(CHALLENGE), CHALLENGE, RP);
		const saved = { publicKey: made.publicKey, alg: made.alg, signCount: 5 };
		const refused = (bend: Parameters<SoftAuthenticator['assert']>[1], words: RegExp, s = saved) =>
			expect(() => verifyAssertion(device.assert(CHALLENGE, bend), CHALLENGE, RP, s)).toThrow(words);
		refused({ counter: 5 }, /went backwards/);
		refused({ counter: 9, signature: Buffer.from('not der') }, /does not match/);
		refused({ counter: 9, signature: createHash('sha256').update('x').digest() }, /does not match/);
		refused({ counter: 9, type: 'webauthn.create' }, /different kind/);
		refused({ counter: 9, flags: 0x01 }, /did not check/);
		const other = new SoftAuthenticator(-8);
		const otherMade = verifyRegistration(other.register(CHALLENGE), CHALLENGE, RP);
		expect(() =>
			verifyAssertion(device.assert(CHALLENGE, { counter: 9 }), CHALLENGE, RP, {
				publicKey: otherMade.publicKey,
				alg: -8,
				signCount: 0,
			}),
		).toThrow(/does not match/);
		// A saved key that does not fit its algorithm makes the check itself fail: still a plain refusal.
		expect(() =>
			verifyAssertion(device.assert(CHALLENGE, { counter: 10 }), CHALLENGE, RP, {
				publicKey: otherMade.publicKey,
				alg: -7,
				signCount: 0,
			}),
		).toThrow(/does not match/);
	});
});

/** A browser that says plainly it was not inside another page is fine. */
function crossOriginFalse(device: SoftAuthenticator) {
	return verifyRegistration(device.register(CHALLENGE, { crossOrigin: false }), CHALLENGE, RP);
}
