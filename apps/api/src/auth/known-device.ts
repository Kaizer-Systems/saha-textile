import { randomUUID } from 'node:crypto';

import type { AuthRateLimitAction } from '@saha-textile/core-domain';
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
 * id, this browser's own random id for it, and a keyed hash of the two under the server's token key. Nothing is stored
 * on the server, so it holds on any number of API copies; a cookie made up by an outsider fails the hash. A shop's
 * shared counter computer remembers the last few people who signed in on it.
 *
 * The browser's id is what its own tries are counted under (`passwordBudget`), so guesses made anywhere else never use
 * up the budget of a browser the person signs in on.
 */
const COOKIE = 'st_admin_known';
/** How many accounts one browser remembers; the oldest drops off. */
const REMEMBERED = 12;
/** A device stays known for this long after its last sign-in. */
const KNOWN_FOR_SECONDS = 180 * 24 * 60 * 60;
const SEPARATOR = '~';

const marked = (adminUserId: string, device: string): string => `known-device:${adminUserId}:${device}`;

interface RememberedAccount {
	adminUserId: string;
	device: string;
	mark: string;
}

type RequestWithCookies = FastifyRequest & { cookies?: Record<string, string | undefined> };

/** The accounts this browser's cookie names, newest first, each still paired with its mark. */
function remembered(request: FastifyRequest, config: AppConfig): RememberedAccount[] {
	const raw = (request as RequestWithCookies).cookies?.[cookieName(COOKIE, config)] ?? '';
	return raw
		.split(SEPARATOR)
		.map((entry) => entry.split('.'))
		.filter((parts): parts is [string, string, string] => parts.length === 3 && parts.every((part) => !!part))
		.map(([adminUserId, device, mark]) => ({ adminUserId, device, mark }));
}

/** The entries whose mark is the server's own: accounts that really did sign in here. */
function proven(request: FastifyRequest, config: AppConfig): RememberedAccount[] {
	const hasher = new TokenHasher(config);
	return remembered(request, config).filter((entry) =>
		hasher.matches(marked(entry.adminUserId, entry.device), entry.mark),
	);
}

/** This browser's id for the account when it has signed in as it before, or null. */
export function knownDevice(request: FastifyRequest, config: AppConfig, adminUserId: string): string | null {
	return proven(request, config).find((entry) => entry.adminUserId === adminUserId)?.device ?? null;
}

/** Whether any operator has signed in on this browser before. */
export function isStaffDevice(request: FastifyRequest, config: AppConfig): boolean {
	return proven(request, config).length > 0;
}

/** One count of tries: the limit it is held to, and what it is counted under. */
export interface TryBudget {
	action: AuthRateLimitAction;
	identifier: string;
}

/** The count a password try is taken from: the browser's own when it has signed in as the person, else the shared one. */
export const passwordBudget = (who: string, device: string | null): TryBudget =>
	device
		? { action: 'admin_known_device', identifier: `${who}:${device}` }
		: { action: 'admin_login', identifier: who };

/** One try at an operator's own password from a signed-in screen: the count it is taken from, and who is asking. */
export interface PasswordTry {
	/** The browser's id, or the session's when the browser carries none: a session was opened by signing in here. */
	device: string;
	ip: string;
	userAgent: string | undefined;
	requestId: string | null;
}

/** Describes a try made on a request that already holds an admin session. */
export const passwordTryOf = (
	request: FastifyRequest,
	config: AppConfig,
	principal: { userId: string; sessionId: string },
): PasswordTry => ({
	device: knownDevice(request, config, principal.userId) ?? principal.sessionId,
	ip: request.ip,
	userAgent: request.headers['user-agent'],
	requestId: typeof request.id === 'string' ? request.id : null,
});

/** Called on every successful admin sign-in: this browser now knows the account, under the id it already had for it. */
export function rememberDevice(
	request: FastifyRequest,
	reply: FastifyReply,
	config: AppConfig,
	adminUserId: string,
): void {
	const hasher = new TokenHasher(config);
	const others = remembered(request, config).filter((entry) => entry.adminUserId !== adminUserId);
	const device = knownDevice(request, config, adminUserId) ?? randomUUID();
	const entries = [{ adminUserId, device, mark: hasher.hash(marked(adminUserId, device)) }, ...others].slice(
		0,
		REMEMBERED,
	);
	void reply.setCookie(
		cookieName(COOKIE, config),
		entries.map((entry) => `${entry.adminUserId}.${entry.device}.${entry.mark}`).join(SEPARATOR),
		sessionCookieOptions(config, KNOWN_FOR_SECONDS),
	);
}
