import type { ConsentLocale } from '@saha-textile/contracts';
import type { FastifyRequest } from 'fastify';

import type { ConsentRequestMeta } from './marketing-consent.service';

/**
 * Who asked, for the proof: the address and browser (hashed before they are kept), the page's language (Bengali or
 * English, from the body or `?locale=`) and the client's request key.
 */
export function consentMeta(
	request: FastifyRequest,
	body: { locale?: ConsentLocale; requestKey?: string } = {},
): ConsentRequestMeta {
	const asked = body.locale ?? (request.query as Record<string, unknown> | undefined)?.['locale'];
	const userAgent = request.headers['user-agent'];
	return {
		ip: request.ip,
		userAgent: typeof userAgent === 'string' ? userAgent : null,
		locale: asked === 'bn' ? 'bn' : 'en',
		requestKey: body.requestKey ?? null,
	};
}
