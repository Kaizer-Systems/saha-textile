import { type KeyObject, sign } from 'node:crypto';

import {
	KeptSignIns,
	MailDropRefused,
	type ImportedMail,
	type KeptSession,
	type MailDropPort,
} from '@saha-textile/core-domain';
import { z } from 'zod';

import { GmailApiError } from './gmail-mailbox.js';
import { API, CONTACT_CALL_MS, EARLY_MS, IMPORT_PATH, SIGN_IN_TIMEOUT_MS, TOKEN, tooFast } from './google.js';
import { importBody } from './mime.js';

/** Adding mail, and nothing else: no reading, sending, labelling or deleting. */
const INSERT = 'https://www.googleapis.com/auth/gmail.insert';
/** The longest life Google allows a signed request for a token. */
const SIGNED_FOR_S = 3600;

/** A Google service account's key. The private key is a key object, so printing the settings never shows it. */
export interface ServiceAccountKey {
	email: string;
	keyId: string;
	privateKey: KeyObject;
}

export interface GmailMailDropConfig {
	key: ServiceAccountKey;
	/** Where mail goes when no mailbox is chosen. */
	address: string;
	fetch?: typeof fetch;
	now?: () => number;
}

const Token = z.object({ access_token: z.string(), expires_in: z.number() });
const Placed = z.object({ id: z.string() });
/** Google's own short word for a refusal: `unauthorized_client`, `accessNotConfigured`. Nothing else of its answer is kept. */
const CODE = z.string().regex(/^\w{1,60}$/);
const Refusal = z.object({
	error: z.union([
		CODE,
		z
			.object({ errors: z.tuple([z.object({ reason: CODE })], z.unknown()) })
			.transform(({ errors: [{ reason }] }) => reason),
	]),
});

/**
 * Places Contact Us mail in a Gmail mailbox of the Workspace domain with a service account that may only add mail
 * (`gmail.insert`), so it arrives whether or not the mailbox is connected in the admin (the developer, 2 Jan 2027). The
 * Workspace's administrator gives the account that one right for the domain; the request names the mailbox it acts for.
 *
 * Signs in with Node's own crypto and `fetch`. A refusal carries Google's short error code or the HTTP status, never the
 * key, a token or the mail. Access tokens live only in memory.
 */
export class GmailMailDrop implements MailDropPort {
	readonly address: string;
	private readonly fetchImpl: typeof fetch;
	private readonly now: () => number;
	/** Access tokens, by the mailbox they act for. */
	private readonly signIns: KeptSignIns;

	constructor(private readonly config: GmailMailDropConfig) {
		this.address = config.address;
		this.fetchImpl = config.fetch ?? fetch;
		this.now = config.now ?? Date.now;
		this.signIns = new KeptSignIns(this.now);
	}

	async place(address: string, mail: ImportedMail): Promise<{ id: string | null }> {
		const token = await this.accessToken(address);
		let response = await this.import(token, mail);
		// Withdrawn or out of time before Google said so: one new sign-in, then it is a refusal.
		if (response.status === 401) response = await this.import(await this.accessToken(address, token), mail);
		if (response.ok) {
			const placed = Placed.safeParse(await response.json().catch(() => null));
			return { id: placed.success ? placed.data.id : null };
		}
		// Only these say for certain that nothing was placed: who asks, or what it may do, was refused.
		if (response.status === 401 || (response.status === 403 && !(await tooFast(response))))
			throw await refused(response);
		throw new GmailApiError('Gmail import failed', response.status);
	}

	private import(token: string, mail: ImportedMail): Promise<Response> {
		return this.fetchImpl(`${API}${IMPORT_PATH}`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify(importBody(mail)),
			signal: AbortSignal.timeout(CONTACT_CALL_MS),
		});
	}

	/** An access token that acts for this mailbox, from memory or from a new sign-in; `stale` is one Google just refused. */
	private async accessToken(address: string, stale?: string): Promise<string> {
		const { token } = await this.signIns.get(address, () => this.signIn(address), {
			marginMs: EARLY_MS,
			...(stale === undefined ? {} : { stale }),
		});
		return token;
	}

	private async signIn(address: string): Promise<KeptSession> {
		const response = await this.fetchImpl(TOKEN, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
				assertion: this.signed(address),
			}),
			signal: AbortSignal.timeout(SIGN_IN_TIMEOUT_MS),
		});
		if (!response.ok) {
			if (response.status >= 500 || response.status === 429)
				throw new GmailApiError('Google sign-in failed', response.status);
			throw await refused(response);
		}
		const token = Token.parse(await response.json());
		return { token: token.access_token, expiresAt: this.now() + token.expires_in * 1000 };
	}

	/** The signed request for a token (RFC 7523): this account, for this mailbox, for adding mail only. */
	private signed(address: string): string {
		const { email, keyId, privateKey } = this.config.key;
		const issuedAt = Math.floor(this.now() / 1000);
		const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
		const text = `${part({ alg: 'RS256', typ: 'JWT', kid: keyId })}.${part({
			iss: email,
			sub: address,
			scope: INSERT,
			aud: TOKEN,
			iat: issuedAt,
			exp: issuedAt + SIGNED_FOR_S,
		})}`;
		return `${text}.${sign('sha256', Buffer.from(text), privateKey).toString('base64url')}`;
	}
}

async function refused(response: Response): Promise<MailDropRefused> {
	const said = Refusal.safeParse(await response.json().catch(() => null));
	return new MailDropRefused(said.success ? said.data.error : String(response.status));
}
