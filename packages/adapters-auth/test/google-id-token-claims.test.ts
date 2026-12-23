import { OAuthProviderUnavailableError, OAuthTokenInvalidError } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GoogleIdTokenVerifier } from '../src/index.js';

/**
 * Claim edge cases the main suite does not reach: loosely-typed claims that must not count as
 * proof, the empty-string forms of the fail-closed checks, and the refusal's public shape.
 */
const { verifyIdToken } = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));

vi.mock('google-auth-library', () => ({
	OAuth2Client: class {
		verifyIdToken = verifyIdToken;
	},
}));

const CLIENT_ID = '1234.apps.googleusercontent.com';

const ticket = (payload: Record<string, unknown> | undefined) => ({ getPayload: () => payload });

describe('GoogleIdTokenVerifier claim edges', () => {
	beforeEach(() => {
		verifyIdToken.mockReset();
	});

	it.each([
		['the string "true"', 'true'],
		['the number 1', 1],
		['null', null],
	])('treats email_verified given as %s as unverified', async (_label, value) => {
		verifyIdToken.mockResolvedValue(ticket({ sub: 'g_sub_1', email: 'a@example.test', email_verified: value }));

		const identity = await new GoogleIdTokenVerifier(CLIENT_ID).verify({ credential: 'jwt', expectedNonce: null });

		expect(identity.emailVerified).toBe(false);
		expect(identity.email).toBeNull();
	});

	it('returns a null email when a verified token carries no address', async () => {
		verifyIdToken.mockResolvedValue(ticket({ sub: 'g_sub_1', email_verified: true }));

		const identity = await new GoogleIdTokenVerifier(CLIENT_ID).verify({ credential: 'jwt', expectedNonce: null });

		expect(identity).toEqual({
			provider: 'google',
			subject: 'g_sub_1',
			email: null,
			emailVerified: true,
			displayName: null,
		});
	});

	it('rejects a token whose subject is an empty string', async () => {
		verifyIdToken.mockResolvedValue(ticket({ sub: '', email_verified: true }));

		await expect(
			new GoogleIdTokenVerifier(CLIENT_ID).verify({ credential: 'jwt', expectedNonce: null }),
		).rejects.toThrow(/no subject/);
	});

	it('rejects a token missing the nonce we minted', async () => {
		verifyIdToken.mockResolvedValue(ticket({ sub: 'g_sub_1', email_verified: true }));

		await expect(
			new GoogleIdTokenVerifier(CLIENT_ID).verify({ credential: 'jwt', expectedNonce: 'n1' }),
		).rejects.toThrow(/nonce mismatch/);
	});

	it('rejects a nonce that differs only in letter case', async () => {
		verifyIdToken.mockResolvedValue(ticket({ sub: 'g_sub_1', email_verified: true, nonce: 'N1' }));

		await expect(
			new GoogleIdTokenVerifier(CLIENT_ID).verify({ credential: 'jwt', expectedNonce: 'n1' }),
		).rejects.toThrow(/nonce mismatch/);
	});

	it('refuses an empty client id as unconfigured, without calling the library', async () => {
		await expect(
			new GoogleIdTokenVerifier('').verify({ credential: 'jwt', expectedNonce: null }),
		).rejects.toBeInstanceOf(OAuthProviderUnavailableError);
		expect(verifyIdToken).not.toHaveBeenCalled();
	});

	it('refuses an expired token as token-invalid, never as provider-unavailable', async () => {
		verifyIdToken.mockRejectedValue(new Error('Token used too late, 1 > 0'));

		const refusal = new GoogleIdTokenVerifier(CLIENT_ID).verify({ credential: 'jwt', expectedNonce: null });

		await expect(refusal).rejects.toBeInstanceOf(OAuthTokenInvalidError);
	});

	it('passes the browser credential to the library unchanged', async () => {
		verifyIdToken.mockResolvedValue(ticket({ sub: 'g_sub_1', email_verified: true }));

		await new GoogleIdTokenVerifier(CLIENT_ID).verify({ credential: 'header.payload.sig', expectedNonce: null });

		expect(verifyIdToken).toHaveBeenCalledWith({ idToken: 'header.payload.sig', audience: CLIENT_ID });
	});
});
