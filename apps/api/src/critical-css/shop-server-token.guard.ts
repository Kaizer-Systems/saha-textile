import { createHash, timingSafeEqual } from 'node:crypto';

import {
	type CanActivate,
	type ExecutionContext,
	HttpException,
	HttpStatus,
	Inject,
	Injectable,
	NotFoundException,
	UnauthorizedException,
} from '@nestjs/common';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { SharedLimit } from '../infra/cluster/shared-limit';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Calls a minute per address: a shop copy asks only when a page meets something its answer does not cover. */
const LIMIT = 1200;
const WINDOW_MS = 60_000;

/**
 * Lets a request through only with `Authorization: Bearer <SHOP_SERVER_TOKEN>` (`config.shopServer.token`; a server
 * refuses a weak one at start), compared in constant time on equal-length digests, at most 1200 a minute per address
 * across every API copy (counted by `SharedLimit`; a Redis outage lets the call through). Without a configured key the
 * address does not exist: every route answers 404, and each shop copy keeps its own critical CSS. The edge also
 * answers 404 for `/internal/` on every public host, so only the shop's server reaches these routes, over the private
 * network.
 */
@Injectable()
export class ShopServerTokenGuard implements CanActivate {
	private readonly token: string | null;

	constructor(
		@Inject(APP_CONFIG) config: Pick<AppConfig, 'shopServer'>,
		@Inject(SharedLimit) private readonly limit: Pick<SharedLimit, 'take'>,
	) {
		this.token = config.shopServer.token ?? null;
	}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		if (!this.token) throw new NotFoundException();
		const req = context.switchToHttp().getRequest<{ headers: Record<string, unknown>; ip?: string }>();
		const turn = await this.limit.take(`shop-server:${req.ip ?? 'unknown'}`, LIMIT, WINDOW_MS);
		if (!turn.allowed) throw new HttpException('Too many requests.', HttpStatus.TOO_MANY_REQUESTS);
		const given = String(req.headers['authorization'] ?? '').replace(/^Bearer /, '');
		if (!timingSafeEqual(digest(given), digest(this.token))) throw new UnauthorizedException();
		return true;
	}
}
