import { randomBytes } from 'node:crypto';

import {
	BadRequestException,
	type CallHandler,
	ConflictException,
	type ExecutionContext,
	ForbiddenException,
	HttpException,
	HttpStatus,
	Inject,
	Injectable,
	type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
	CLOUD_CONFIRM_HEADER,
	CLOUD_WAIT_MS,
	type CloudChangePreview,
	cloudRequestSchema,
} from '@saha-textile/release-console-contracts';
import { type Observable, tap } from 'rxjs';

import { CloudDescriber, type Described } from './cloud-describe.js';
import { CLOUD_CHANGE, bodyHash, matchRoute } from './cloud-routes.js';
import { LockService } from './lock.service.js';
import { sessionOf } from './session.guard.js';
import { parseBody } from '../common/parse.js';
import { DevicesStore } from '../devices/devices-store.js';
import { PushService } from '../push/push.service.js';
import { ServerSettings } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

/** A token is taken for 10 minutes after it is given: long enough to read, type the PIN, and try again once. */
export const TOKEN_MINUTES = 10;
/** At most this many tokens wait per session, so a page cannot pile them up. */
export const TOKENS_PER_SESSION = 20;

interface Held {
	token: string;
	session: string;
	method: string;
	path: string;
	hash: string;
	notBefore: number;
	until: number;
	sending: boolean;
	change: Described;
}

interface ChangeRequest {
	method: string;
	url: string;
	headers: Record<string, string | string[] | undefined>;
	body?: unknown;
}

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
/**
 * The console's address as the browser shows it ("console.sahatextile.com"): the page's origin, else the host asked,
 * when it is a plain host name.
 */
const hostOf = (req: Pick<ChangeRequest, 'headers'>): string => {
	const origin = one(req.headers['origin']) ?? '';
	const host = (/^https?:\/\/([^/]+)$/.exec(origin)?.[1] ?? one(req.headers['host']) ?? '').toLowerCase();
	return /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/.test(host) ? host : 'this console';
};

/**
 * The server safeguard for cloud changes (round 7 December brief, part A; Q1 A, Q2 A). On the console's server, a
 * change to servers, DNS, Cloudflare or a secret is confirmed in two steps: the page asks what its exact request
 * changes and gets a one-time token, and the API takes that token only 5 seconds later, for that session, method,
 * path and body (its PIN and typed name aside), and only once. The route's own device check and audit still run; once
 * it is done, the change is recorded with its device and pushed, critical, to every other device. On the Mac nothing
 * changes: no token is asked for and nothing is pushed.
 */
@Injectable()
export class CloudConfirm {
	private readonly tokens = new Map<string, Held>();

	constructor(
		@Inject(ServerSettings) private readonly settings: ServerSettings,
		@Inject(LockService) private readonly lock: LockService,
		@Inject(DevicesStore) private readonly devices: DevicesStore,
		@Inject(CloudDescriber) private readonly describer: CloudDescriber,
		@Inject(PushService) private readonly push: PushService,
		@Inject(ConsoleStore) private readonly store: ConsoleStore,
	) {}

	/** On the console's server only. */
	on(): boolean {
		return this.settings.mode === 'server';
	}

	/** Whether a marked route's request needs a token: on the server, unless its describer leaves it out. */
	needs(method: string, path: string): boolean {
		if (!this.on()) return false;
		const route = matchRoute(method, path);
		// A marked route the table does not know is refused without a token: the safeguard fails closed.
		return route === null || this.describer.applies(route);
	}

	/** What a change does, and its token: given before the dialog may be confirmed. */
	async preview(
		session: string | undefined,
		req: Pick<ChangeRequest, 'headers'>,
		raw: unknown,
	): Promise<CloudChangePreview> {
		const request = parseBody(cloudRequestSchema, raw);
		if (!this.on()) return { applies: false };
		const route = matchRoute(request.method, request.path);
		if (!route) throw new BadRequestException('The console does not know that change.');
		if (!this.describer.applies(route)) return { applies: false };
		const now = Date.now();
		this.prune(now);
		// A dialog asks again as its request is edited: its older unspent token for the same change is dropped, so edits
		// never fill the session's cap (review R5 F9).
		for (const [t, h] of this.tokens)
			if (h.session === session && h.method === request.method && h.path === request.path && !h.sending)
				this.tokens.delete(t);
		const mine = [...this.tokens.values()].filter((h) => h.session === session).length;
		if (mine >= TOKENS_PER_SESSION)
			throw new HttpException('Too many changes are waiting to be confirmed. Close a dialog first.', 429);
		const change = await this.describer.describe(route, request.body);
		const token = randomBytes(32).toString('hex');
		this.tokens.set(token, {
			token,
			session: session as string,
			method: request.method,
			path: request.path,
			hash: bodyHash(request.body),
			notBefore: Date.now() + CLOUD_WAIT_MS,
			until: now + TOKEN_MINUTES * 60_000,
			sending: false,
			change,
		});
		const device = this.lock.deviceOf(session);
		const name = (device && this.devices.get(device)?.name) || 'a browser not listed in Devices';
		return {
			applies: true,
			token,
			waitMs: CLOUD_WAIT_MS,
			rows: change.rows,
			where: change.where,
			means: change.means,
			askedFrom: `${name} · ${hostOf(req)}`,
			title: change.title ?? null,
			phoneRows: change.phoneRows ?? null,
		};
	}

	/** Takes a change's token before its route runs; refuses a missing, early, late, used or mismatched one. */
	hold(req: ChangeRequest): Held {
		const token = one(req.headers[CLOUD_CONFIRM_HEADER]);
		const h = token ? this.tokens.get(token) : undefined;
		if (!h)
			throw new HttpException(
				'On the console’s server this change shows what it changes first: open it again and confirm after 5 seconds.',
				HttpStatus.PRECONDITION_REQUIRED,
			);
		const now = Date.now();
		if (now > h.until) {
			this.tokens.delete(h.token);
			throw new HttpException(
				'This confirmation has expired: open the change again.',
				HttpStatus.PRECONDITION_REQUIRED,
			);
		}
		const path = req.url.split('?')[0] as string;
		if (h.session !== sessionOf(req) || h.method !== req.method || h.path !== path || h.hash !== bodyHash(req.body))
			throw new ForbiddenException('This confirmation was given for another change: open the change again.');
		if (now < h.notBefore)
			throw new HttpException('Read what changes first: it can be confirmed 5 seconds after it is shown.', 425);
		if (h.sending) throw new ConflictException('This change is being sent already.');
		h.sending = true;
		return h;
	}

	/** A refused try (a wrong PIN, a vendor's refusal) keeps the token for another try within its time. */
	release(h: Held): void {
		h.sending = false;
	}

	/** Done: the token is spent, the change is recorded with its device, and every other device is told. */
	done(h: Held): void {
		this.tokens.delete(h.token);
		const device = this.lock.deviceOf(h.session);
		// Only a device its passkey proved is left out of the push; one a browser only said it is hears too (R5 F12).
		const proven = this.lock.provenDeviceOf(h.session);
		const name = (device && this.devices.get(device)?.name) || 'a browser not listed in Devices';
		const said = device && device !== proven ? ' (said by a PIN browser, not proven by its passkey)' : '';
		const c = h.change;
		this.store.audit(c.project, 'cloud-change', `${c.vendor} · ${c.named} · from ${name}${said}`);
		const url = c.repo ? `/p/${c.project}/r/${c.repo}/audit` : '/';
		void this.push
			.changeMade({ vendor: c.vendor, generic: c.generic, named: c.named, url }, device, proven)
			.catch(() => 0);
	}

	private prune(now: number): void {
		for (const [token, h] of this.tokens) if (now > h.until && !h.sending) this.tokens.delete(token);
	}
}

/** Runs CloudConfirm around every route marked `@CloudChange()`. */
@Injectable()
export class CloudChangeInterceptor implements NestInterceptor {
	constructor(
		@Inject(Reflector) private readonly reflector: Reflector,
		@Inject(CloudConfirm) private readonly confirm: CloudConfirm,
	) {}

	intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
		if (!this.reflector.get<boolean | undefined>(CLOUD_CHANGE, ctx.getHandler())) return next.handle();
		const req = ctx.switchToHttp().getRequest<ChangeRequest>();
		if (!this.confirm.needs(req.method, req.url.split('?')[0] as string)) return next.handle();
		const held = this.confirm.hold(req);
		return next.handle().pipe(
			tap({
				next: () => this.confirm.done(held),
				error: () => this.confirm.release(held),
			}),
		);
	}
}
