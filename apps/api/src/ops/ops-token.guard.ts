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
import { type OpsCallerKind, OpsKeys, opsServerOf } from './ops-key';

export const OPS_CALLER_KEY = 'ops:caller';

/**
 * Names who calls a route of the operations address (on the handler, or on the controller for all of its routes).
 * A route with no mark is the servers' own, so a route added later is closed to the console's key until it is marked,
 * and closed at the edge until docker/production/nginx/edge.conf.template names it ($ops_closed);
 * scripts/deploy/edge-config.test.mjs keeps the marks and the edge's list in step.
 */
export const OpsCaller = (caller: OpsCallerKind) => SetMetadata(OPS_CALLER_KEY, caller);

/** 60 calls a minute: the console reads once a minute per screen, a server's own tools call about 22 times. */
const LIMIT = 60;
const WINDOW_MS = 60_000;

/**
 * Lets a request through only with `Authorization: Bearer <key>`, at most 60 a minute for each server or address across
 * every API copy (N-13: counted in Redis by `SharedLimit`; a Redis outage lets the request through to the key check).
 * Two keys (`OpsKeys`), so that the key kept on the operator's computer cannot do what the servers do:
 *
 * - `OPS_TOKEN` (`config.ops.token`) is the servers' own key. It opens every route.
 * - `OPS_CONSOLE_TOKEN` (`config.ops.consoleToken`) is the Release Console's key. It opens only the routes marked
 *   `@OpsCaller('console')`: the console's reads and its one notice. On any other route it is a wrong key (401).
 *
 * Who is counted (owner, 25 Dec 2026). On the private network every server's scaler calls from the same address, so
 * three healthy servers used up one address's count between them:
 *
 * - Every call first takes a place in its address's count, before its key is looked at, so a caller past it is refused
 *   whatever it sends and a guess past it learns nothing.
 * - The servers' key, with the name of its server (`OPS_SERVER_HEADER`), gives that place back and takes one in that
 *   server's own count. The name is read only once the key has matched: from anybody else it means nothing.
 *
 * A server refuses a weak key at start, and the same value for both. Without a key that opens the route, the route
 * does not exist: it answers 404.
 */
@Injectable()
export class OpsTokenGuard implements CanActivate {
	private readonly reflector = new Reflector();
	private readonly keys: OpsKeys;

	constructor(
		@Inject(APP_CONFIG) config: Pick<AppConfig, 'ops'>,
		@Inject(SharedLimit) private readonly limit: Pick<SharedLimit, 'take' | 'giveBack'>,
	) {
		this.keys = new OpsKeys(config.ops);
	}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const caller =
			this.reflector.getAllAndOverride<OpsCallerKind | undefined>(OPS_CALLER_KEY, [
				context.getHandler(),
				context.getClass(),
			]) ?? 'servers';
		if (!this.keys.openable(caller)) throw new NotFoundException();
		const req = context.switchToHttp().getRequest<{ headers: Record<string, unknown>; ip?: string }>();
		const address = `ops:${req.ip ?? 'unknown'}`;
		await this.count(address);
		const holder = this.keys.holder(req.headers['authorization']);
		// The servers' key opens every route; the console's key only the console's.
		if (holder !== 'servers' && holder !== caller) throw new UnauthorizedException();
		const server = holder === 'servers' ? opsServerOf(req.headers) : null;
		if (server) {
			await this.limit.giveBack(address);
			await this.count(`ops:server:${server}`);
		}
		return true;
	}

	private async count(key: string): Promise<void> {
		const turn = await this.limit.take(key, LIMIT, WINDOW_MS);
		if (!turn.allowed) throw new HttpException('Too many requests.', HttpStatus.TOO_MANY_REQUESTS);
	}
}
