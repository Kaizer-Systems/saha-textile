import type { IncomingMessage } from 'node:http';

import {
	type CanActivate,
	type ExecutionContext,
	Injectable,
	SetMetadata,
	UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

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

/**
 * Every route needs an unlocked session unless it is marked `@Open()`, or it is marked `@ReaderMay()` and the request
 * came with the Mac's Fleet service token (never on the Mac itself, where there is no Access check).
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
		if (this.reflector.getAllAndOverride<boolean>(OPEN, targets)) return true;
		const req = ctx.switchToHttp().getRequest<GuardRequest>();
		if (this.lock.valid(sessionOf(req))) return true;
		if (this.reflector.getAllAndOverride<boolean>(READER, targets) && this.access.isReader(req.raw)) return true;
		throw new UnauthorizedException('The console is locked.');
	}
}
