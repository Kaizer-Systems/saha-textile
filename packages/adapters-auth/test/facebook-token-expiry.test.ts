import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FacebookTokenVerifier } from '../src/facebook-token.verifier';

/**
 * Expiry boundaries and URL encoding of the Facebook path. Meta's network is replaced by a
 * function answering debug_token then /me; no real app, token or secret is needed.
 */
const APP_ID = '1234567890';
const SECRET = 'app-secret-not-a-real-one';
const NOW_MS = Date.UTC(2026, 11, 19, 0, 0, 0);

function answeringFetch(debug: Record<string, unknown>, profile: Record<string, unknown> = {}) {
	return vi.fn(async (url: string | URL | Request) => {
		if (String(url).includes('debug_token')) {
			return new Response(JSON.stringify({ data: debug }), { status: 200 });
		}
		return new Response(JSON.stringify(profile), { status: 200 });
	});
}

const validDebug = { app_id: APP_ID, is_valid: true, user_id: 'fb_sub_1' };

describe('FacebookTokenVerifier expiry and encoding', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW_MS);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('rejects a token that expires at this exact second', async () => {
		const fetchImpl = answeringFetch({ ...validDebug, expires_at: NOW_MS / 1000 });
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await expect(verifier.verify({ credential: 'tok', expectedNonce: null })).rejects.toThrow(/expired/);
	});

	it('accepts a token that expires one second from now', async () => {
		const fetchImpl = answeringFetch({ ...validDebug, expires_at: NOW_MS / 1000 + 1 });
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await expect(verifier.verify({ credential: 'tok', expectedNonce: null })).resolves.toMatchObject({
			subject: 'fb_sub_1',
		});
	});

	it('treats expires_at 0 as a token that never expires', async () => {
		const fetchImpl = answeringFetch({ ...validDebug, expires_at: 0 });
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await expect(verifier.verify({ credential: 'tok', expectedNonce: null })).resolves.toMatchObject({
			subject: 'fb_sub_1',
		});
	});

	it('accepts a token whose expiry is not given at all', async () => {
		const fetchImpl = answeringFetch(validDebug);
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await expect(verifier.verify({ credential: 'tok', expectedNonce: null })).resolves.toMatchObject({
			subject: 'fb_sub_1',
		});
	});

	it('rejects a token whose is_valid is truthy but not true', async () => {
		const fetchImpl = answeringFetch({ ...validDebug, is_valid: 'true' });
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await expect(verifier.verify({ credential: 'tok', expectedNonce: null })).rejects.toThrow(/not valid/);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('rejects a token whose app id is our id as a number rather than a string', async () => {
		const fetchImpl = answeringFetch({ ...validDebug, app_id: Number(APP_ID) });
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await expect(verifier.verify({ credential: 'tok', expectedNonce: null })).rejects.toThrow(/another app/);
	});

	it('refuses when only the app secret is missing, without calling Graph', async () => {
		const fetchImpl = answeringFetch(validDebug);
		const verifier = new FacebookTokenVerifier(APP_ID, '', fetchImpl as unknown as typeof fetch);

		await expect(verifier.verify({ credential: 'tok', expectedNonce: null })).rejects.toThrow();
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('percent-encodes a credential carrying URL characters in both calls', async () => {
		const fetchImpl = answeringFetch(validDebug);
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await verifier.verify({ credential: 'a&b=c#d', expectedNonce: null });

		const urls = fetchImpl.mock.calls.map(([url]) => String(url));
		expect(urls).toHaveLength(2);
		for (const url of urls) {
			expect(url).toContain(encodeURIComponent('a&b=c#d'));
			expect(url).not.toContain('a&b=c#d');
		}
	});

	it('sends the app access token as id|secret, percent-encoded', async () => {
		const fetchImpl = answeringFetch(validDebug);
		const verifier = new FacebookTokenVerifier(APP_ID, SECRET, fetchImpl as unknown as typeof fetch);

		await verifier.verify({ credential: 'tok', expectedNonce: null });

		const debugUrl = String(fetchImpl.mock.calls[0]?.[0]);
		expect(debugUrl).toContain(`access_token=${encodeURIComponent(`${APP_ID}|${SECRET}`)}`);
	});
});
