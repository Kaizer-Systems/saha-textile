import { describe, expect, it } from 'vitest';

import { accessTeam } from '../test/kit.js';
import { ACCESS_HEADER, AccessCheck, fromThisComputer } from './access.js';

const SETTINGS = { team: 'saha-textile', aud: 'portal-aud' };
const ISSUER = 'https://saha-textile.cloudflareaccess.com';
const NOW = 1_800_000_000_000;

/** A stand-in for Cloudflare's keys address: answers `body` (or throws), counting the asks. */
function keysAddress(answer: () => Response) {
	const asked: string[] = [];
	const fetchKeys: typeof fetch = async (input) => {
		asked.push(String(input));
		return answer();
	};
	return { asked, fetchKeys };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function claims(over: Record<string, unknown> = {}) {
	return { iss: ISSUER, aud: ['portal-aud'], exp: NOW / 1000 + 600, email: 'Owner@Example.test', ...over };
}

describe('a request from this computer', () => {
	it('has one of the Mac’s own names and no Cloudflare header', () => {
		expect(fromThisComputer({ host: 'localhost:3215' })).toBe(true);
		expect(fromThisComputer({ host: '127.0.0.1' })).toBe(true);
		expect(fromThisComputer({ host: '[::1]:8090' })).toBe(true);
		expect(fromThisComputer({ host: 'LOCALHOST' })).toBe(true);
		expect(fromThisComputer({ host: 'localhost', 'cf-ray': 'x' })).toBe(false);
		expect(fromThisComputer({ host: 'docs.example.test' })).toBe(false);
		expect(fromThisComputer({})).toBe(false);
	});
});

describe('the Cloudflare Access check', () => {
	const team = accessTeam();

	it('takes a valid token and answers its email, or a service token’s client ID', async () => {
		const address = keysAddress(() => json(team.certs));
		const check = new AccessCheck(SETTINGS, address.fetchKeys, () => NOW);
		expect(await check.check({ [ACCESS_HEADER]: team.token(claims()) })).toEqual({
			kind: 'signed-in',
			email: 'Owner@Example.test',
			service: '',
		});
		const service = claims({ aud: 'portal-aud', email: undefined, common_name: 'link-check.access' });
		expect(await check.check({ [ACCESS_HEADER]: team.token(service) })).toEqual({
			kind: 'signed-in',
			email: '',
			service: 'link-check.access',
		});
		expect(address.asked).toEqual([`${ISSUER}/cdn-cgi/access/certs`]);
	});

	it('answers missing without a token', async () => {
		const check = new AccessCheck(SETTINGS, keysAddress(() => json(team.certs)).fetchKeys, () => NOW);
		expect(await check.check({})).toEqual({ kind: 'missing' });
		expect(await check.check({ [ACCESS_HEADER]: '' })).toEqual({ kind: 'missing' });
	});

	it('refuses a token from another team or application, out of date, or not well formed', async () => {
		const check = new AccessCheck(SETTINGS, keysAddress(() => json(team.certs)).fetchKeys, () => NOW);
		const invalid = { kind: 'invalid' };
		const now = NOW / 1000;
		for (const token of [
			team.token(claims({ iss: 'https://other.cloudflareaccess.com' })),
			team.token(claims({ aud: ['another-app'] })),
			team.token(claims({ exp: now - 61 })),
			team.token(claims({ nbf: now + 61 })),
			team.token(claims(), { alg: 'HS256', kid: 'key-1' }),
			team.token({ iss: ISSUER }),
			'one.two',
			'not json.at all.x',
		])
			expect(await check.check({ [ACCESS_HEADER]: token })).toEqual(invalid);
		expect(
			await check.check({ [ACCESS_HEADER]: team.token(claims({ exp: now - 59, nbf: now + 59 })) }),
		).toMatchObject({
			kind: 'signed-in',
		});
	});

	it('refuses a token signed by another key, or naming a key the team does not have', async () => {
		const other = accessTeam();
		const address = keysAddress(() => json(team.certs));
		let now = NOW;
		const check = new AccessCheck(SETTINGS, address.fetchKeys, () => now);
		expect(await check.check({ [ACCESS_HEADER]: other.token(claims()) })).toEqual({ kind: 'invalid' });
		expect(await check.check({ [ACCESS_HEADER]: team.token(claims(), { alg: 'RS256', kid: 'unknown' }) })).toEqual({
			kind: 'invalid',
		});
		// An unknown key is asked for again at most once a minute.
		expect(address.asked).toHaveLength(1);
		now += 60_000;
		expect(await check.check({ [ACCESS_HEADER]: team.token(claims(), { alg: 'RS256', kid: 'unknown' }) })).toEqual({
			kind: 'invalid',
		});
		expect(address.asked).toHaveLength(2);
	});

	it('learns a new key after a minute, and keeps the keys it knows when the keys cannot be read', async () => {
		const next = accessTeam('key-2');
		let answer = () => json(team.certs);
		let now = NOW;
		const check = new AccessCheck(SETTINGS, keysAddress(() => answer()).fetchKeys, () => now);
		expect(await check.check({ [ACCESS_HEADER]: team.token(claims()) })).toMatchObject({ kind: 'signed-in' });
		for (const failing of [
			() => json({ errors: ['down'] }, 503),
			() => json({ nothing: true }),
			() => new Response('not json'),
			() => {
				throw new Error('offline');
			},
		]) {
			now += 60_000;
			answer = failing;
			expect(
				await check.check({ [ACCESS_HEADER]: next.token(claims(), { alg: 'RS256', kid: 'key-2' }) }),
			).toEqual({
				kind: 'invalid',
			});
			expect(await check.check({ [ACCESS_HEADER]: team.token(claims()) })).toMatchObject({ kind: 'signed-in' });
		}
		now += 60_000;
		answer = () => json({ keys: [{ kty: 'EC', kid: 'ec' }, ...next.certs.keys] });
		expect(
			await check.check({ [ACCESS_HEADER]: next.token(claims(), { alg: 'RS256', kid: 'key-2' }) }),
		).toMatchObject({
			kind: 'signed-in',
		});
		expect(await check.check({ [ACCESS_HEADER]: team.token(claims()) })).toEqual({ kind: 'invalid' });
	});
});
