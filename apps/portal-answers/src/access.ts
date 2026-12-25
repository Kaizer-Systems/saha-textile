import { type KeyObject, createPublicKey, verify } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import { z } from 'zod';

import type { AccessSettings } from './settings.js';

/** The header Cloudflare Access adds to every request it lets through (Node lower-cases header names). */
export const ACCESS_HEADER = 'cf-access-jwt-assertion';
/** Clock difference allowed on `exp` and `nbf`. */
const LEEWAY_S = 60;
/** The signing keys are asked for again, for a key the program does not know, at most this often. */
const REFETCH_MS = 60_000;
const FETCH_TIMEOUT_MS = 10_000;
/** This computer's own names for itself. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A request from the Mac itself (as the Release Console's access-check.ts): its Host is one of the Mac's own names and
 * it carries no Cloudflare header. Whatever comes through the tunnel carries the public name and Cloudflare's own
 * headers (cf-ray, cf-connecting-ip …), which no caller can take off.
 */
export function fromThisComputer(headers: IncomingHttpHeaders): boolean {
	const host = typeof headers.host === 'string' ? headers.host.replace(/:\d+$/, '').toLowerCase() : '';
	return LOCAL_HOSTS.has(host) && !Object.keys(headers).some((name) => name.toLowerCase().startsWith('cf-'));
}

const headerSchema = z.object({ alg: z.literal('RS256'), kid: z.string().min(1) });
const claimsSchema = z.object({
	iss: z.string(),
	aud: z.union([z.string(), z.array(z.string())]),
	exp: z.number(),
	nbf: z.number().optional(),
	/** A person's token carries their email; a service token has none, so it is nobody on the list. */
	email: z.string().default(''),
	/** A service token's own client ID; a person's token has none. */
	common_name: z.string().default(''),
});
type Claims = z.infer<typeof claimsSchema>;
const certsSchema = z.object({ keys: z.array(z.unknown()) });
const rsaKeySchema = z.object({
	kid: z.string().min(1),
	kty: z.literal('RSA'),
	n: z.string().min(1),
	e: z.string().min(1),
});

/** What a request's token says: a signed-in email (or a service token's client ID), no token, or one that is not valid. */
export type Verdict = { kind: 'signed-in'; email: string; service: string } | { kind: 'missing' } | { kind: 'invalid' };

/** A token part's JSON, or null when it is not base64url JSON. */
function partJson(part: string): unknown {
	try {
		return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
	} catch {
		return null;
	}
}

/**
 * The Cloudflare Access check, the Release Console's approach without Nest or Fastify: the token must be RS256, signed
 * by one of the team's keys (https://<team>.cloudflareaccess.com/cdn-cgi/access/certs), issued by the team, in date
 * (60 s leeway) and for the portal's Access application (`aud`). The keys are cached; an unknown key id fetches them
 * again at most once a minute, with a time limit. The token is never logged or kept.
 */
export class AccessCheck {
	private keys = new Map<string, KeyObject>();
	private fetchedAt = Number.NEGATIVE_INFINITY;
	private fetching: Promise<void> = Promise.resolve();

	constructor(
		private readonly access: AccessSettings,
		private readonly fetchKeysFrom: typeof fetch = fetch,
		private readonly now: () => number = Date.now,
	) {}

	async check(headers: IncomingHttpHeaders): Promise<Verdict> {
		const token = headers[ACCESS_HEADER];
		if (typeof token !== 'string' || token === '') return { kind: 'missing' };
		const claims = await this.verify(token);
		return claims === null
			? { kind: 'invalid' }
			: { kind: 'signed-in', email: claims.email, service: claims.common_name };
	}

	/** The token's claims when it is signed by the team's Access keys and they hold now; else null. */
	private async verify(token: string): Promise<Claims | null> {
		const parts = token.split('.');
		if (parts.length !== 3) return null;
		const [head, body, signature] = parts as [string, string, string];
		const header = headerSchema.safeParse(partJson(head));
		const claims = claimsSchema.safeParse(partJson(body));
		if (!header.success || !claims.success || !this.claimsHold(claims.data)) return null;
		const key = await this.keyFor(header.data.kid);
		if (key === undefined) return null;
		return verify('sha256', Buffer.from(`${head}.${body}`), key, Buffer.from(signature, 'base64url'))
			? claims.data
			: null;
	}

	private claimsHold(claims: Claims): boolean {
		const now = this.now() / 1000;
		const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
		return (
			claims.iss === `https://${this.access.team}.cloudflareaccess.com` &&
			audiences.includes(this.access.aud) &&
			now <= claims.exp + LEEWAY_S &&
			now >= (claims.nbf ?? Number.NEGATIVE_INFINITY) - LEEWAY_S
		);
	}

	/** The key a token names: asked for again when unknown, at most once a minute; requests at once share one ask. */
	private async keyFor(kid: string): Promise<KeyObject | undefined> {
		if (!this.keys.has(kid) && this.now() - this.fetchedAt >= REFETCH_MS) {
			this.fetchedAt = this.now();
			this.fetching = this.fetchKeys();
		}
		await this.fetching;
		return this.keys.get(kid);
	}

	/** Reads the team's signing keys; when they cannot be read, the keys already known stay. */
	private async fetchKeys(): Promise<void> {
		try {
			const res = await this.fetchKeysFrom(
				`https://${this.access.team}.cloudflareaccess.com/cdn-cgi/access/certs`,
				{
					signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
				},
			);
			const certs = certsSchema.safeParse(await res.json());
			if (!res.ok || !certs.success) return;
			const keys = new Map<string, KeyObject>();
			for (const entry of certs.data.keys) {
				const jwk = rsaKeySchema.safeParse(entry);
				if (jwk.success)
					keys.set(
						jwk.data.kid,
						createPublicKey({ key: { kty: 'RSA', n: jwk.data.n, e: jwk.data.e }, format: 'jwk' }),
					);
			}
			this.keys = keys;
		} catch {
			// Network trouble or a body that is not JSON: keep the keys already known.
		}
	}
}
