import { type KeyObject, createPublicKey, verify } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';

import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { type AccessSettings, ServerSettings } from './server-env.js';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** The header Cloudflare Access adds to every request it lets through (Node lower-cases header names). */
export const ACCESS_HEADER = 'cf-access-jwt-assertion';
/** Clock difference allowed on `exp` and `nbf`. */
const LEEWAY_S = 60;
/** The signing keys are asked for again, for a key the console does not know, at most this often. */
const REFETCH_MS = 60_000;
const FETCH_TIMEOUT_MS = 10_000;
/**
 * The agents' own Access application covers /api/agent/* (frames, and the stream's WebSocket upgrade). Only a plain
 * path counts: no dot or percent sign, so no path that could lead elsewhere takes an agent's token.
 */
const AGENT_PATH = /^\/api\/agent\/[A-Za-z0-9_/-]*$/;
/** This computer's own names for itself (and Docker's name for the Mac, as a local agent container calls it). */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'host.docker.internal']);

/**
 * A request from the Mac itself, to a console on the Mac that the tunnel also reaches (`pnpm console:tunnel`): its
 * Host is one of the Mac's own names and it carries no Cloudflare header. Whatever comes through the tunnel carries
 * the public name and Cloudflare's own headers (cf-ray, cf-connecting-ip …), which no caller can take off.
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
	/** A service token's Client ID; people's tokens carry an email instead. */
	common_name: z.string().optional(),
});
type Claims = z.infer<typeof claimsSchema>;
const certsSchema = z.object({ keys: z.array(z.unknown()) });
const rsaKeySchema = z.object({
	kid: z.string().min(1),
	kty: z.literal('RSA'),
	n: z.string().min(1),
	e: z.string().min(1),
});

/** A token part's JSON, or null when it is not base64url JSON. */
function partJson(part: string): unknown {
	try {
		return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
	} catch {
		return null;
	}
}

/**
 * The Cloudflare Access check (Servers Anywhere brief, C1), on only when `CONSOLE_ACCESS_TEAM` and
 * `CONSOLE_ACCESS_AUD` are set. Every request but `GET /api/health` must carry a valid Access token: RS256, signed by
 * the team's keys, issued by the team, in date, and for the right Access application. There are two (owner, 6 Dec):
 * people (the whole host, `CONSOLE_ACCESS_AUD`) and agents (only /api/agent/*, service tokens, the optional
 * `CONSOLE_ACCESS_AGENT_AUD`). Under /api/agent/ a token of either application is taken; everywhere else only the
 * people's. Without an agents' tag, /api/agent/* takes the people's alone.
 *
 * It is a Fastify `onRequest` hook, not a Nest guard: it answers before the body is read (a stranger cannot make
 * the console parse a 40 MB body), before routing (unknown addresses and the app's own files are covered too), and
 * whatever a route's `@Open()` mark says. A WebSocket upgrade routed by Fastify (such as GET /api/agent/stream) is an
 * ordinary request to it, so it is checked the same way; an upgrade served from the Node server's own 'upgrade' event
 * never reaches Fastify, so that code asks `allows()`, the same check. The console's own session check (SessionGuard)
 * still runs after the hook.
 * The token is never logged or kept.
 *
 * On the Mac the check is on only while the Cloudflare tunnel reaches it (Access settings written by `pnpm
 * console:tunnel start`): then a request from the Mac itself (fromThisComputer) goes on as before, and every other
 * one needs its Access token. On a server nothing is exempt.
 */
@Injectable()
export class AccessCheck {
	private keys = new Map<string, KeyObject>();
	private fetchedAt = Number.NEGATIVE_INFINITY;
	private fetching: Promise<void> = Promise.resolve();
	/** Requests the hook let through with the Mac's Fleet service token (`CONSOLE_ACCESS_READER_ID`). */
	private readonly readers = new WeakSet<IncomingMessage>();

	constructor(private readonly settings: ServerSettings) {}

	enabled(): boolean {
		return this.settings.access !== null;
	}

	/** Adds the check to the console's Fastify server, before it starts; nothing when the check is off. */
	install(server: FastifyInstance): void {
		if (this.settings.access === null) return;
		server.addHook('onRequest', (req, reply) => this.onRequest(req, reply));
	}

	/**
	 * Whether a request may reach the console: always on the Mac (no Access settings); else when it carries a valid
	 * Access token for its path (the people's application everywhere, the agents' too under /api/agent/). `path` is
	 * the request's URL; a query is ignored. For requests that never pass through Fastify, such as a WebSocket upgrade
	 * served from the Node server's 'upgrade' event. The health check's exemption is the hook's, not this.
	 */
	async allows(path: string, headers: IncomingHttpHeaders): Promise<boolean> {
		const verdict = await this.judge(path, headers);
		return verdict === 'ok' || verdict === 'reader';
	}

	/**
	 * Whether the hook let this request through with the Mac's Fleet service token: a valid Access token whose
	 * `common_name` is `CONSOLE_ACCESS_READER_ID`. SessionGuard lets such a request reach `@ReaderMay()` routes without a
	 * session. Always false on the Mac, where the hook is not added.
	 */
	isReader(raw: IncomingMessage): boolean {
		return this.readers.has(raw);
	}

	/** The same as `isReader`, for a request that never passes through Fastify (a WebSocket upgrade). */
	async isReaderRequest(path: string, headers: IncomingHttpHeaders): Promise<boolean> {
		return (await this.judge(path, headers)) === 'reader';
	}

	/** Lets the request on, or answers 401 with a plain message. */
	async onRequest(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
		if (req.method === 'GET' && req.url.split('?')[0] === '/api/health') return undefined;
		const verdict = await this.judge(req.url, req.headers);
		if (verdict === 'missing')
			return reply.code(401).send({ statusCode: 401, message: 'Sign in through Cloudflare Access first.' });
		if (verdict === 'invalid')
			return reply
				.code(401)
				.send({ statusCode: 401, message: 'The Cloudflare Access sign-in is not valid. Sign in again.' });
		if (verdict === 'reader') this.readers.add(req.raw);
		return undefined;
	}

	/** The one check behind the hook and `allows()`. */
	private async judge(url: string, headers: IncomingHttpHeaders): Promise<'ok' | 'reader' | 'missing' | 'invalid'> {
		const access = this.settings.access;
		if (access === null || (this.settings.mode === 'mac' && fromThisComputer(headers))) return 'ok';
		const token = headers[ACCESS_HEADER];
		if (typeof token !== 'string' || token === '') return 'missing';
		const claims = await this.verify(token, url.split('?')[0] as string, access);
		if (claims === null) return 'invalid';
		return access.readerId !== null && claims.common_name === access.readerId ? 'reader' : 'ok';
	}

	/** The token's claims when it is signed by the team's Access keys and they hold now, for this path; else null. */
	private async verify(token: string, path: string, access: AccessSettings): Promise<Claims | null> {
		const parts = token.split('.');
		if (parts.length !== 3) return null;
		const [head, body, signature] = parts as [string, string, string];
		const header = headerSchema.safeParse(partJson(head));
		const claims = claimsSchema.safeParse(partJson(body));
		if (!header.success || !claims.success || !this.claimsHold(claims.data, access, path)) return null;
		const key = await this.keyFor(header.data.kid, access.team);
		if (key === undefined) return null;
		return verify('sha256', Buffer.from(`${head}.${body}`), key, Buffer.from(signature, 'base64url'))
			? claims.data
			: null;
	}

	private claimsHold(claims: Claims, access: AccessSettings, path: string): boolean {
		const now = Date.now() / 1000;
		const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
		const accepted =
			access.agentAud !== null && AGENT_PATH.test(path) ? [access.aud, access.agentAud] : [access.aud];
		return (
			claims.iss === `https://${access.team}.cloudflareaccess.com` &&
			audiences.some((aud) => accepted.includes(aud)) &&
			now <= claims.exp + LEEWAY_S &&
			now >= (claims.nbf ?? Number.NEGATIVE_INFINITY) - LEEWAY_S
		);
	}

	/** The key a token names: asked for again when unknown, at most once a minute; requests at once share one ask. */
	private async keyFor(kid: string, team: string): Promise<KeyObject | undefined> {
		if (!this.keys.has(kid) && Date.now() - this.fetchedAt >= REFETCH_MS) {
			this.fetchedAt = Date.now();
			this.fetching = this.fetchKeys(team);
		}
		await this.fetching;
		return this.keys.get(kid);
	}

	/** Reads the team's signing keys; when they cannot be read, the keys already known stay. */
	private async fetchKeys(team: string): Promise<void> {
		try {
			const res = await fetch(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`, {
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			});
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
