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

/** 60 reads a minute per address: the console reads once a minute per screen. */
const LIMIT = 60;
const WINDOW_MS = 60_000;

/**
 * Lets a request through only with `Authorization: Bearer <OPS_TOKEN>` (`config.ops.token`; a server
 * refuses a weak one at start), compared in constant time on equal-length digests, at most 60 a minute
 * per address across every API copy (N-13: counted in Redis by `SharedLimit`; a Redis outage lets the
 * read through). Without a configured key the address does not exist: every route answers 404.
 */
@Injectable()
export class OpsTokenGuard implements CanActivate {
	private readonly token: string | null;

	constructor(
		@Inject(APP_CONFIG) config: Pick<AppConfig, 'ops'>,
		@Inject(SharedLimit) private readonly limit: Pick<SharedLimit, 'take'>,
	) {
		this.token = config.ops.token ?? null;
	}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		if (!this.token) throw new NotFoundException();
		const req = context.switchToHttp().getRequest<{ headers: Record<string, unknown>; ip?: string }>();
		const turn = await this.limit.take(`ops:${req.ip ?? 'unknown'}`, LIMIT, WINDOW_MS);
		if (!turn.allowed) throw new HttpException('Too many requests.', HttpStatus.TOO_MANY_REQUESTS);
		const given = String(req.headers['authorization'] ?? '').replace(/^Bearer /, '');
		if (!timingSafeEqual(digest(given), digest(this.token))) throw new UnauthorizedException();
		return true;
	}
}
