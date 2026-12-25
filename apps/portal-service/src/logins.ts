import { argon2Sync, randomBytes, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

/** Who a login is, as the histories name them. Every role opens the whole portal; only a developer downloads or imports answers. */
export const ROLES = ['developer', 'owner', 'ca'] as const;
export type Role = (typeof ROLES)[number];

/** How the pages name each role. */
export const ROLE_LABELS: Record<Role, string> = { developer: 'the developer', owner: 'the owner', ca: 'the CA' };

/** One person who can sign in to the portal, as the list keeps them. The PIN is there only as a one-way hash. */
export interface Login {
	/** What they type first, and what the histories name them by: a short name, or their email. */
	id: string;
	email: string;
	name: string;
	role: Role;
	pin: string;
}

/** Argon2id at the least strength OWASP asks for: 19 MiB, 2 passes, 1 lane. Node has it built in. */
const STRENGTH = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 } as const;
const HASH = /^argon2id\$19456\$2\$1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

const derive = (pin: string, nonce: Buffer): Buffer =>
	argon2Sync('argon2id', { message: Buffer.from(pin, 'utf8'), nonce, ...STRENGTH });

/** A PIN's one-way hash, with its own random salt. */
export function hashPin(pin: string): string {
	const nonce = randomBytes(16);
	const { memory, passes, parallelism } = STRENGTH;
	return `argon2id$${memory}$${passes}$${parallelism}$${nonce.toString('base64url')}$${derive(pin, nonce).toString('base64url')}`;
}

/** Whether `pin` is the one `hash` was made from. */
export function pinMatches(pin: string, hash: string): boolean {
	const [, salt, tag] = HASH.exec(hash) as unknown as [string, string, string];
	return timingSafeEqual(derive(pin, Buffer.from(salt, 'base64url')), Buffer.from(tag, 'base64url'));
}

export const PIN = /^\d{6}$/;
/** A short name, or an email used as the login ID. */
export const LOGIN_ID =
	/^[a-z0-9][a-z0-9._-]{1,31}$|^[a-z0-9][a-z0-9._%+-]{0,62}@[a-z0-9][a-z0-9.-]{0,62}\.[a-z]{2,24}$/;
const EMAIL = /^[^\s@=,]+@[^\s@=,]+\.[^\s@=,]+$/;

/** What someone typed as their email or login ID, as the list keeps it: lower case, no spaces ("Super Admin"). */
export const normalId = (typed: string): string => typed.replace(/\s+/g, '').toLowerCase();

const loginSchema = z.strictObject({
	id: z.string().regex(LOGIN_ID, 'a login ID is 2 to 32 letters, digits, dots, dashes or underscores, or an email'),
	email: z.string().regex(EMAIL, 'an email address, in lower case').toLowerCase(),
	name: z.string().trim().min(1).max(80),
	role: z.enum(ROLES),
	pin: z.string().regex(HASH, 'a PIN hash made by pnpm portal:logins'),
});

/** The list: every login ID and email belongs to one person, and a developer can always sign in. */
export const loginsSchema = z.array(loginSchema).superRefine((logins, ctx) => {
	const taken = new Set<string>();
	for (const login of logins) {
		for (const name of new Set([login.id, login.email])) {
			if (taken.has(name)) ctx.addIssue({ code: 'custom', message: 'two logins share a login ID or an email' });
			taken.add(name);
		}
	}
	if (!logins.some((login) => login.role === 'developer'))
		ctx.addIssue({ code: 'custom', message: 'one login at least is a developer' });
});

/**
 * The list on one line, as Infisical and the server's settings file keep it (`PORTAL_LOGINS`): JSON in base64url, so no
 * character in it means anything to Compose or a shell. It is packed, not secret-proof: treat it like a password.
 */
export function packLogins(logins: readonly Login[]): string {
	return Buffer.from(JSON.stringify(loginsSchema.parse(logins)), 'utf8').toString('base64url');
}

/** The list from its one line, or an error that never repeats it. */
export function unpackLogins(line: string): Login[] {
	let value: unknown;
	try {
		value = JSON.parse(Buffer.from(line.trim(), 'base64url').toString('utf8'));
	} catch {
		throw new Error('the list of logins cannot be read; make it again with pnpm portal:logins');
	}
	const parsed = loginsSchema.safeParse(value);
	if (!parsed.success)
		throw new Error(
			`the list of logins is not right: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
		);
	return parsed.data;
}
