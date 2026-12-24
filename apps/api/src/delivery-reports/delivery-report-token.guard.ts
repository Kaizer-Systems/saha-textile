import { createHash, timingSafeEqual } from 'node:crypto';

import {
	type CanActivate,
	type ExecutionContext,
	Inject,
	Injectable,
	NotFoundException,
	UnauthorizedException,
} from '@nestjs/common';

import { APP_CONFIG, type AppConfig } from '../config/app-config';

/** The header the message provider sends the key in. */
export const DELIVERY_REPORT_TOKEN_HEADER = 'x-delivery-report-token';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** The first value of a header or query value given once or several times; anything else is no value. */
function firstText(value: unknown): string | null {
	const one = Array.isArray(value) ? (value as unknown[])[0] : value;
	return typeof one === 'string' && one.length > 0 ? one : null;
}

/**
 * Lets a delivery-report call through only with the key `MSG91_RECEIPT_TOKEN` (`config.ops.msg91ReceiptToken`), sent
 * in the `x-delivery-report-token` header or, for a provider that cannot add a header, as the address's `token` value
 * (every log writes it as `{{token}}`). The two are compared as SHA-256 digests in constant time, so neither the time
 * taken nor the key's length says how close a guess came. A missing key and a wrong one get the same 401. While no key
 * is set the address does not exist: 404. The request limit in front of every write (counted in Redis for every API
 * copy) also counts these calls.
 */
@Injectable()
export class DeliveryReportTokenGuard implements CanActivate {
	private readonly key: Buffer | null;

	constructor(@Inject(APP_CONFIG) config: Pick<AppConfig, 'ops'>) {
		this.key = config.ops.msg91ReceiptToken ? digest(config.ops.msg91ReceiptToken) : null;
	}

	canActivate(context: ExecutionContext): boolean {
		if (!this.key) throw new NotFoundException();
		const req = context
			.switchToHttp()
			.getRequest<{ headers: Record<string, unknown>; query?: Record<string, unknown> }>();
		const given = firstText(req.headers[DELIVERY_REPORT_TOKEN_HEADER]) ?? firstText(req.query?.['token']) ?? '';
		if (!timingSafeEqual(digest(given), this.key)) throw new UnauthorizedException();
		return true;
	}
}
