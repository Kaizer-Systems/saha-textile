import { createHash, timingSafeEqual } from 'node:crypto';

import {
	type CanActivate,
	type ExecutionContext,
	HttpException,
	HttpStatus,
	Inject,
	Injectable,
	NotFoundException,
	SetMetadata,
	UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { SharedLimit } from '../infra/cluster/shared-limit';

/**
 * Who calls a route of the operations address. `console`: the Release Console, from outside, through the edge.
 * `servers`: the servers themselves (the server scripts, the scaler and its watcher), on the private network only.
 */
export type OpsCallerKind = 'console' | 'servers';

export const OPS_CALLER_KEY = 'ops:caller';

/**
 * Names who calls a route of the operations address (on the handler, or on the controller for all of its routes).
 * A route with no mark is the servers' own, so a route added later is closed to the console's key until it is marked,
 * and closed at the edge until docker/production/nginx/edge.conf.template names it ($ops_closed);
 * scripts/deploy/edge-config.test.mjs keeps the marks and the edge's list in step.
 */
export const OpsCaller = (caller: OpsCallerKind) => SetMetadata(OPS_CALLER_KEY, caller);

const digest = (value: string) => createHash('sha256').update(value).digest();

/** 60 reads a minute per address: the console reads once a minute per screen. */
const LIMIT = 60;
const WINDOW_MS = 60_000;

/**
 * Lets a request through only with `Authorization: Bearer <key>`, compared in constant time on equal-length digests,
 * at most 60 a minute per address across every API copy (N-13: counted in Redis by `SharedLimit`; a Redis outage lets
 * the request through to the key check). Two keys, so that the key kept on the operator's computer cannot do what the
 * servers do:
 *
 * - `OPS_TOKEN` (`config.ops.token`) is the servers' own key. It opens every route.
 * - `OPS_CONSOLE_TOKEN` (`config.ops.consoleToken`) is the Release Console's key. It opens only the routes marked
 *   `@OpsCaller('console')`: the console's reads and its one notice. On any other route it is a wrong key (401).
 *
 * A server refuses a weak key at start, and the same value for both. Without a key that opens the route, the route
 * does not exist: it answers 404.
 */
@Injectable()
export class OpsTokenGuard implements CanActivate {
	private readonly reflector = new Reflector();
	private readonly keys: Record<OpsCallerKind, Buffer | null>;

	constructor(
		@Inject(APP_CONFIG) config: Pick<AppConfig, 'ops'>,
		@Inject(SharedLimit) private readonly limit: Pick<SharedLimit, 'take'>,
	) {
		this.keys = {
			servers: config.ops.token ? digest(config.ops.token) : null,
			console: config.ops.consoleToken ? digest(config.ops.consoleToken) : null,
		};
	}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const caller =
			this.reflector.getAllAndOverride<OpsCallerKind | undefined>(OPS_CALLER_KEY, [
				context.getHandler(),
				context.getClass(),
			]) ?? 'servers';
		// The servers' key opens every route; the console's key only the console's.
		const accepted = [this.keys.servers, caller === 'console' ? this.keys.console : null].filter(
			(key): key is Buffer => key !== null,
		);
		if (accepted.length === 0) throw new NotFoundException();
		const req = context.switchToHttp().getRequest<{ headers: Record<string, unknown>; ip?: string }>();
		const turn = await this.limit.take(`ops:${req.ip ?? 'unknown'}`, LIMIT, WINDOW_MS);
		if (!turn.allowed) throw new HttpException('Too many requests.', HttpStatus.TOO_MANY_REQUESTS);
		const given = digest(String(req.headers['authorization'] ?? '').replace(/^Bearer /, ''));
		// Every accepted key is compared, so the time taken does not say which one matched.
		const matches = accepted.map((key) => timingSafeEqual(given, key));
		if (!matches.includes(true)) throw new UnauthorizedException();
		return true;
	}
}
