import type { FastifyReply, FastifyRequest } from 'fastify';

import { cookieName, sessionCookieOptions } from '../common/cookies';
import type { AppConfig } from '../config/app-config';
import { TokenHasher } from './token-hasher';

/**
 * "This browser has signed in as this person before" (Users and Roles R2, as decided 23 Dec 2026): a staff ID is a
 * short, guessable sign-in name, so from a device that has never signed in it works with the password only, never
 * with the six-digit PIN. A PIN sign-in by staff ID is let through to the PIN check only when the browser shows it
 * has signed in as that account before.
 *
 * The proof is a cookie the server sets on every successful admin sign-in: for each account that signed in here, its
 * id and a keyed hash of it under the server's token key. Nothing is stored on the server, so it holds on any number
 * of API copies; a cookie made up by an outsider fails the hash. A shop's shared counter computer remembers the last
 * few people who signed in on it.
 */
const COOKIE = 'st_admin_known';
/** How many accounts one browser remembers; the oldest drops off. */
const REMEMBERED = 12;
/** A device stays known for this long after its last sign-in. */
const KNOWN_FOR_SECONDS = 180 * 24 * 60 * 60;
const SEPARATOR = '~';

const mark = (hasher: TokenHasher, adminUserId: string): string => hasher.hash(`known-device:${adminUserId}`);

type RequestWithCookies = FastifyRequest & { cookies?: Record<string, string | undefined> };

/** The accounts this browser's cookie names, newest first, each still paired with its mark. */
function remembered(request: FastifyRequest, config: AppConfig): { adminUserId: string; mark: string }[] {
	const raw = (request as RequestWithCookies).cookies?.[cookieName(COOKIE, config)] ?? '';
	return raw
		.split(SEPARATOR)
		.map((entry) => entry.split('.'))
		.filter((parts): parts is [string, string] => parts.length === 2 && !!parts[0] && !!parts[1])
		.map(([adminUserId, value]) => ({ adminUserId, mark: value }));
}

/** Whether this browser has signed in as the account before: its entry is there and its mark is the server's. */
export function isKnownDevice(request: FastifyRequest, config: AppConfig, adminUserId: string): boolean {
	const hasher = new TokenHasher(config);
	return remembered(request, config).some(
		(entry) => entry.adminUserId === adminUserId && hasher.matches(`known-device:${adminUserId}`, entry.mark),
	);
}

/** Called on every successful admin sign-in: this browser now knows the account. */
export function rememberDevice(
	request: FastifyRequest,
	reply: FastifyReply,
	config: AppConfig,
	adminUserId: string,
): void {
	const hasher = new TokenHasher(config);
	const others = remembered(request, config).filter((entry) => entry.adminUserId !== adminUserId);
	const entries = [{ adminUserId, mark: mark(hasher, adminUserId) }, ...others].slice(0, REMEMBERED);
	void reply.setCookie(
		cookieName(COOKIE, config),
		entries.map((entry) => `${entry.adminUserId}.${entry.mark}`).join(SEPARATOR),
		sessionCookieOptions(config, KNOWN_FOR_SECONDS),
	);
}
