import type { IncomingMessage } from 'node:http';

import {
	type CanActivate,
	type ExecutionContext,
	ForbiddenException,
	Injectable,
	SetMetadata,
	UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IDLE_HEADER } from '@saha-textile/release-console-contracts';

import { LockService } from './lock.service.js';
import { AccessCheck } from '../server-mode/access-check.js';

export const SESSION_HEADER = 'x-console-session';
const OPEN = 'console:open';
const READER = 'console:reader-may';
/** Marks a route that answers without unlocking: health and the lock routes. */
export const Open = (): MethodDecorator & ClassDecorator => SetMetadata(OPEN, true);
/**
 * Marks a read the Mac's Fleet service token may make without a session (Servers Anywhere brief, C1): the request
 * must carry a valid Access token whose `common_name` is `CONSOLE_ACCESS_READER_ID` (AccessCheck.isReader).
 */
export const ReaderMay = (): MethodDecorator => SetMetadata(READER, true);

interface HeaderRequest {
	headers: Record<string, string | string[] | undefined>;
}
/** The request as Nest hands it over on Fastify: `raw` is Node's own request, which the Access check marked. */
interface GuardRequest extends HeaderRequest {
	raw: IncomingMessage;
}
export const sessionOf = (req: HeaderRequest): string | undefined => {
	const v = req.headers[SESSION_HEADER];
	return Array.isArray(v) ? v[0] : v;
};

/** How long ago the page's person last touched it, in seconds; now, for a caller that does not say (a script). */
export const idleOf = (req: HeaderRequest): number => {
	const seconds = Number(req.headers[IDLE_HEADER]);
	return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
};

/**
 * Every route needs an unlocked session unless it is marked `@Open()`, or it is marked `@ReaderMay()` and the request
 * came with the Mac's Fleet service token (never on the Mac itself, where there is no Access check). That token reaches
 * only the `@ReaderMay()` routes: elsewhere, `@Open()` ones included, it is refused. A session of the console's first
 * account opens nothing until that account has a name.
 */
@Injectable()
export class SessionGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly lock: LockService,
		private readonly access: AccessCheck,
	) {}

	canActivate(ctx: ExecutionContext): boolean {
		const targets = [ctx.getHandler(), ctx.getClass()];
		const req = ctx.switchToHttp().getRequest<GuardRequest>();
		const readerMay = this.reflector.getAllAndOverride<boolean>(READER, targets) === true;
		// The Mac's Fleet service token reads Fleet and offers an agent's key, nothing else: every other route refuses it,
		// the PIN unlock included, so it cannot lock the owner out with wrong tries (review R5).
		if (!readerMay && this.access.isReader(req.raw))
			throw new ForbiddenException('The Fleet reader’s token only reads Fleet.');
		if (this.reflector.getAllAndOverride<boolean>(OPEN, targets)) return true;
		const session = sessionOf(req);
		if (session && this.lock.valid(session)) {
			this.lock.used(session, idleOf(req));
			if (this.lock.whoIs(session)) return true;
			// The console's first account, before its name: every change must have somebody's name in the audit.
			throw new UnauthorizedException('Say who you are first: your name, email and login ID.');
		}
		if (readerMay && this.access.isReader(req.raw)) return true;
		throw new UnauthorizedException('The console is locked.');
	}
}
