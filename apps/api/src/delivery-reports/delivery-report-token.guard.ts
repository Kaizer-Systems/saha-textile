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
import type { FastifyRequest } from 'fastify';

import { resolveClientIp } from '../common/request-context';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { SharedLimit } from '../infra/cluster/shared-limit';

/** The header the message provider sends the key in. */
export const DELIVERY_REPORT_TOKEN_HEADER = 'x-delivery-report-token';

const tooMany = () => new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
const digest = (value: string) => createHash('sha256').update(value).digest();

/** The first value of a header or query value given once or several times; anything else is no value. */
function firstText(value: unknown): string | null {
	const one = Array.isArray(value) ? (value as unknown[])[0] : value;
	return typeof one === 'string' && one.length > 0 ? one : null;
}

const WINDOW_MS = 60_000;
/** The budget of calls that carry the right key, all callers together: the provider may call from several addresses. */
const REPORTS = 'delivery-reports';

/**
 * Lets a delivery-report call through only with the key `MSG91_RECEIPT_TOKEN` (`config.ops.msg91ReceiptToken`), sent
 * in the `x-delivery-report-token` header or, for a provider that cannot add a header, as the address's `token` value
 * (every log writes it as `{{token}}`). The two are compared as SHA-256 digests in constant time, so neither the time
 * taken nor the key's length says how close a guess came. A missing key and a wrong one get the same 401. While no key
 * is set the address does not exist: 404.
 *
 * Two counts, both shared by every API copy (`SharedLimit`; a Redis outage lets the call through to the key check). The
 * general request limit leaves these addresses to them:
 *
 * - Every call first takes a place in its address's count, `RATE_LIMIT_MAX` a minute, BEFORE its key is compared, so a
 *   caller past it is refused whatever it sends and a guess past it learns nothing. A missing or wrong key keeps its
 *   place. A refused call takes none.
 * - The right key gives that place back and takes one from the reports' own budget, `DELIVERY_REPORT_RATE_LIMIT_MAX` a
 *   minute: a campaign's reports, one call per message, never use up the tight count.
 */
@Injectable()
export class DeliveryReportTokenGuard implements CanActivate {
	private readonly key: Buffer | null;

	constructor(
		@Inject(APP_CONFIG)
		private readonly config: AppConfig,
		@Inject(SharedLimit) private readonly limit: Pick<SharedLimit, 'take' | 'giveBack'>,
	) {
		this.key = config.ops.msg91ReceiptToken ? digest(config.ops.msg91ReceiptToken) : null;
	}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const request = context
			.switchToHttp()
			.getRequest<FastifyRequest<{ Querystring: Record<string, unknown> | undefined }>>();
		const address = `${REPORTS}:${resolveClientIp(request, this.config)}`;
		if (!(await this.limit.take(address, this.config.rateLimitMax, WINDOW_MS)).allowed) {
			await this.limit.giveBack(address);
			throw tooMany();
		}
		if (!this.key) throw new NotFoundException();
		const given =
			firstText(request.headers[DELIVERY_REPORT_TOKEN_HEADER]) ?? firstText(request.query?.['token']) ?? '';
		if (!timingSafeEqual(digest(given), this.key)) throw new UnauthorizedException();
		await this.limit.giveBack(address);
		if (!(await this.limit.take(REPORTS, this.config.deliveryReportRateLimitMax, WINDOW_MS)).allowed)
			throw tooMany();
		return true;
	}
}
