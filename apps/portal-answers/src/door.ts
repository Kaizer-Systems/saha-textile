import type { IncomingMessage, ServerResponse } from 'node:http';

import { z } from 'zod';

import type { AccessCheck, Verdict } from './access.js';
import { Refusal, headerOf, jsonBody, sendJson } from './http.js';
import type { LoginsStore, Session } from './logins-store.js';
import type { Login } from './logins.js';
import type { Settings } from './settings.js';

/**
 * The portal's own sign-in, all under /__portal/ (accepted brief "Portal sign-in", developer, 25 Dec 2026). Cloudflare
 * Access stays in front of the host; this is the door behind it. Nginx asks `GET /__portal/check` about every request
 * (the Mac's own portal server asks the same), so no page and no file is sent without a yes, and the sign-in page
 * (apps/developer-portal/sign-in) talks to the rest:
 *
 *   GET  /__portal/check    204 yes · 401 sign in first · 403 an owner or CA outside their page
 *   GET  /__portal/who      what this browser's session is, for the sign-in page and every open portal page
 *   POST /__portal/find     { id }       an email or a login ID → whose picture and PIN come next
 *   POST /__portal/enter    { id, pin }  the PIN → a session cookie
 *   POST /__portal/alive                 the person is using the page (scrolling, typing, clicking)
 *   POST /__portal/lock                  the lock button: the session ends
 *   POST /__portal/machine               the release check: ten minutes, for the service token it came through Access with
 */

/** The one page an owner or a CA may open. */
export const GUEST_PAGE = '/engineering-live-context/questions-for-our-ca';
/** What that page is made of: the portal's own scripts, styles, fonts and pictures, and the answers behind it. */
const GUEST_FILES = /^\/(?:assets|img|live)\/|^\/(?:favicon\.ico|manifest\.webmanifest)$/;
/**
 * An address the server in front would read as another one: it decodes `%2e%2e%2f` and follows `..` before it looks
 * for the file, while the address asked about here is still as it was typed. No file of the page's own has either.
 */
const DISGUISED = /%|\.\./;
/**
 * What a page asks by itself without anyone touching it (the Mac's live reload, new answers from another person): never
 * counts as use here. An answer someone sends does, in server.ts.
 */
const QUIET = /^\/(?:__portal|live)\//;

/** Ten unknown IDs a minute from one address, then it waits. */
export const UNKNOWN_LIMIT = 10;
const UNKNOWN_MS = 60_000;

/** Tells a page's own script that an owner or a CA is signed in (nothing trusts it: it only hides the menu). */
export const VIEW_COOKIE = 'st_portal_view';

export interface DoorDeps {
	settings: Settings;
	logins: LoginsStore;
	/** Null when Cloudflare Access is off (the Mac). */
	access: AccessCheck | null;
	now: () => Date;
}

const findBody = z.strictObject({ id: z.string().max(200) });
const enterBody = z.strictObject({ id: z.string().max(200), pin: z.string().max(20) });
const emptyBody = z.strictObject({});

const UNKNOWN = new Refusal(404, 'unknown', 'No login uses that email or login ID. Check it and try again.');
const SLOW = new Refusal(429, 'slow', 'Too many tries. Wait a minute.');

export class Door {
	/** `__Host-`: the browser itself refuses it over plain HTTP or for another host. The Mac has no HTTPS, so not there. */
	readonly cookie: string;
	/**
	 * Unknown IDs tried in the last minute, by address. Kept in memory on purpose: the program is one copy (store.ts),
	 * and a restart only gives an address its ten tries back, in front of a page Cloudflare already guards.
	 */
	private readonly unknown = new Map<string, number[]>();

	constructor(private readonly deps: DoorDeps) {
		this.cookie = deps.access === null ? 'st_portal_session' : '__Host-st_portal_session';
	}

	private now(): number {
		return this.deps.now().getTime();
	}

	/** The session token this browser sent, or null. */
	token(req: IncomingMessage): string | null {
		for (const part of `${req.headers.cookie}`.split(';')) {
			const at = part.indexOf('=');
			if (part.slice(0, at).trim() === this.cookie) return part.slice(at + 1).trim();
		}
		return null;
	}

	session(req: IncomingMessage): Session {
		return this.deps.logins.session(this.token(req), this.now());
	}

	/** Notes that this browser's session is in use. */
	used(req: IncomingMessage): void {
		const token = this.token(req);
		if (token !== null) this.deps.logins.used(token, this.now());
	}

	/** Who Cloudflare Access let in, or null where it is off. A request without a valid token goes no further. */
	async visitor(req: IncomingMessage): Promise<Extract<Verdict, { kind: 'signed-in' }> | null> {
		if (this.deps.access === null) return null;
		const verdict = await this.deps.access.check(req.headers);
		if (verdict.kind === 'missing')
			throw new Refusal(401, 'signed_out', 'Sign in through Cloudflare Access first.');
		if (verdict.kind === 'invalid')
			throw new Refusal(401, 'sign_in_invalid', 'The Cloudflare Access sign-in is not valid. Sign in again.');
		return verdict;
	}

	/**
	 * Whether the person Cloudflare let in may use `login`. An owner or a CA only their own, so a history never names
	 * the wrong one of them; a developer any login; an email that is on nobody's login only a developer's.
	 */
	mayUse(visitor: { email: string } | null, login: Login): boolean {
		if (visitor === null) return true;
		const own = this.deps.logins.find(visitor.email);
		if (own === null) return login.role === 'developer';
		return own.role === 'developer' || own.id === login.id;
	}

	private body<T extends z.ZodType>(req: IncomingMessage, schema: T): Promise<z.infer<T>> {
		return jsonBody(req, schema, { header: ['x-portal-request', 'identity-loom'], devOrigin: null });
	}

	/** The login typed, or a refusal: unknown, or too many unknown ones from this address in a minute. */
	private async loginFor(req: IncomingMessage, typed: string): Promise<Login> {
		const visitor = await this.visitor(req);
		const now = this.now();
		for (const [address, tries] of this.unknown) {
			const recent = tries.filter((at) => at > now - UNKNOWN_MS);
			if (recent.length > 0) this.unknown.set(address, recent);
			else this.unknown.delete(address);
		}
		const address = headerOf(req, 'cf-connecting-ip') ?? 'this computer';
		const tries = this.unknown.get(address) ?? [];
		if (tries.length >= UNKNOWN_LIMIT) throw SLOW;
		const login = this.deps.logins.find(typed);
		if (login !== null && this.mayUse(visitor, login)) return login;
		this.unknown.set(address, [...tries, now]);
		throw UNKNOWN;
	}

	private cookies(token: string, guest: boolean): string[] {
		const secure = this.deps.access === null ? '' : '; Secure';
		const gone = '; Max-Age=0';
		return [
			`${this.cookie}=${token}; Path=/; HttpOnly; SameSite=Lax${secure}${token === '' ? gone : ''}`,
			`${VIEW_COOKIE}=${guest ? 'guest' : ''}; Path=/; SameSite=Lax${secure}${guest ? '' : gone}`,
		];
	}

	/** The question Nginx (or the Mac's portal server) asks about one request, with its address in X-Portal-Uri. */
	private check(req: IncomingMessage, res: ServerResponse): void {
		const session = this.session(req);
		if (session.kind === 'none' || session.kind === 'locked')
			throw new Refusal(401, 'signed_out', 'Sign in to the portal first.');
		if (session.kind === 'open') {
			const path = `${headerOf(req, 'x-portal-uri')}`.split('?', 1).join('');
			const theirs = GUEST_FILES.test(path) || QUIET.test(path) || path.replace(/\/$/, '') === GUEST_PAGE;
			if (session.login.role !== 'developer' && (!theirs || DISGUISED.test(path)))
				throw new Refusal(403, 'not_yours', 'Your login opens the questions page only.');
			if (!QUIET.test(path)) this.used(req);
		}
		res.writeHead(204);
		res.end();
	}

	private who(req: IncomingMessage, res: ServerResponse): void {
		const session = this.session(req);
		if (session.kind === 'none' || session.kind === 'machine') {
			sendJson(res, 200, { state: 'out', nobody: this.deps.logins.all().length === 0 });
			return;
		}
		const { id, name, role } = session.login;
		const now = this.now();
		sendJson(res, 200, {
			state: session.kind,
			login: { id, name, role },
			idleLeft: session.idleLeft,
			until: this.deps.logins.lockedUntil(id, now),
		});
	}

	private async find(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const { id: typed } = await this.body(req, findBody);
		const { id, name } = await this.loginFor(req, typed);
		sendJson(res, 200, { id, name, until: this.deps.logins.lockedUntil(id, this.now()) });
	}

	private async enter(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const { id: typed, pin } = await this.body(req, enterBody);
		const login = await this.loginFor(req, typed);
		const result = this.deps.logins.enter(login.id, pin, this.now(), this.token(req));
		if (result.kind === 'wrong') throw new Refusal(401, 'wrong_pin', 'Wrong PIN.', { left: result.left });
		if (result.kind === 'locked')
			throw new Refusal(423, 'locked', 'Too many wrong tries.', { until: result.until });
		res.setHeader('set-cookie', this.cookies(result.token, login.role !== 'developer'));
		sendJson(res, 200, { ok: true });
	}

	private async alive(req: IncomingMessage, res: ServerResponse): Promise<void> {
		await this.body(req, emptyBody);
		if (this.session(req).kind !== 'open') throw new Refusal(401, 'signed_out', 'Sign in to the portal first.');
		this.used(req);
		sendJson(res, 200, { ok: true });
	}

	private async lock(req: IncomingMessage, res: ServerResponse): Promise<void> {
		await this.body(req, emptyBody);
		const token = this.token(req);
		if (token !== null) this.deps.logins.end(token);
		res.setHeader('set-cookie', this.cookies('', false));
		sendJson(res, 200, { ok: true });
	}

	/** The release check's own way in: only the service token named in the settings, and only through Access. */
	private async machine(req: IncomingMessage, res: ServerResponse): Promise<void> {
		await this.body(req, emptyBody);
		const visitor = await this.visitor(req);
		const { linkCheck } = this.deps.settings;
		if (visitor === null || linkCheck === null || visitor.service !== linkCheck)
			throw new Refusal(403, 'not_a_check', 'This address is for the release check only.');
		res.setHeader('set-cookie', this.cookies(this.deps.logins.enterMachine(this.now()), false));
		sendJson(res, 200, { ok: true });
	}

	/** Answers a request under /__portal/. */
	async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
		switch (`${req.method} ${path}`) {
			case 'GET /__portal/check':
				return this.check(req, res);
			case 'GET /__portal/who':
				return this.who(req, res);
			case 'POST /__portal/find':
				return this.find(req, res);
			case 'POST /__portal/enter':
				return this.enter(req, res);
			case 'POST /__portal/alive':
				return this.alive(req, res);
			case 'POST /__portal/lock':
				return this.lock(req, res);
			case 'POST /__portal/machine':
				return this.machine(req, res);
			default:
				throw new Refusal(404, 'not_found', 'There is nothing at this address.');
		}
	}
}
