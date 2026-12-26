import { createHash, randomUUID } from 'node:crypto';

import {
	Body,
	Controller,
	Get,
	HttpCode,
	HttpStatus,
	Inject,
	Post,
	Query,
	Req,
	UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	type ConsentEvent,
	ConsentReadQuery,
	type ConsentStateResponse,
	ConsentUpdateRequest,
	type GenericAcceptedResponse,
} from '@saha-textile/contracts';
import type { ConsentRepository } from '@saha-textile/core-domain';
import type { FastifyRequest } from 'fastify';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, BindsToPerson, Public } from '../auth/session.guard';
import { cookieNames } from '../common/cookies';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { CONSENT_REPOSITORY } from '../infra/tokens';
import { CatalogRateLimit } from '../catalog/catalog-rate-limit';
import { API_TAGS } from '../openapi-tags';

const DEFAULT_CATEGORIES = {
	necessary: true as const,
	functional: false,
	analytics: false,
	targeting: false,
	marketing: false,
	promotional: false,
};

/**
 * Privacy and consent.
 *
 * Consent is append-only: every change writes a new `consentEvents` row and the latest
 * row is the effective state. That history is the evidence a regulator asks for — "what
 * did this person agree to, and when" cannot be answered by a mutable flag.
 *
 * Guests can consent too (they are the ones seeing the banner before any account exists),
 * so these routes are public and identify a guest by the hashed guest cookie.
 */
@ApiTags(API_TAGS.privacy)
@Controller('privacy')
export class PrivacyController {
	constructor(
		@Inject(CONSENT_REPOSITORY) private readonly consent: ConsentRepository,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		private readonly limits: CatalogRateLimit,
	) {}

	/**
	 * A guest is the random id their browser sent, else their cart cookie. Only a hash is stored. The one place a
	 * guest's key is made: the write and the read both come here with the same id, so a read finds what was written.
	 */
	private guestIdHash(request: FastifyRequest, consentId: string | undefined): string | null {
		const cookies = (request as FastifyRequest & { cookies?: Record<string, string> }).cookies;
		const raw = consentId ?? cookies?.[cookieNames(this.config).guest];
		return raw ? createHash('sha256').update(raw).digest('hex') : null;
	}

	@Get('consent')
	@Public()
	@BindsToPerson()
	@ApiOperation({ operationId: 'getConsent', summary: 'Current effective consent for the caller (user or guest)' })
	async getConsent(
		@Req() request: FastifyRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(ConsentReadQuery)) query: ConsentReadQuery,
	): Promise<ConsentStateResponse> {
		const latest = principal
			? await this.consent.findLatestForUser(principal.userId)
			: await this.findLatestForGuest(request, query.consentId);

		if (!latest) {
			// No record yet: everything optional is OFF. Consent is opt-in, never assumed.
			return { categories: DEFAULT_CATEGORIES, policyVersion: null, updatedAt: null };
		}
		return { categories: latest.categories, policyVersion: latest.policyVersion, updatedAt: latest.createdAt };
	}

	@Post('consent')
	@Public()
	@BindsToPerson()
	@HttpCode(HttpStatus.CREATED)
	@ApiOperation({ operationId: 'updateConsent', summary: 'Record a consent decision (append-only)' })
	async updateConsent(
		@Body(new ZodValidationPipe(ConsentUpdateRequest)) body: ConsentUpdateRequest,
		@Req() request: FastifyRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	): Promise<ConsentStateResponse> {
		await this.limits.enforce('consent_write', { ip: request.ip });
		const event: ConsentEvent = {
			id: `consent_${randomUUID()}`,
			userId: principal?.userId ?? null,
			guestId: principal ? null : this.guestIdHash(request, body.consentId),
			categories: body.categories,
			policyVersion: body.policyVersion,
			source: 'storefront',
			// Hashes only — never a raw IP or user agent.
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};

		await this.consent.append(event);
		return { categories: event.categories, policyVersion: event.policyVersion, updatedAt: event.createdAt };
	}

	/**
	 * Data export request.
	 *
	 * SEAM: the request is acknowledged and (once the job lands) queued. The export itself
	 * spans orders, addresses, consent history and media, and must not be assembled inline
	 * on a request thread. Deliberately not pretending to produce a file yet.
	 */
	@Post('export')
	@HttpCode(HttpStatus.ACCEPTED)
	@ApiOperation({ operationId: 'requestDataExport', summary: 'Request a personal-data export (queued; seam)' })
	async requestExport(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<GenericAcceptedResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return { message: 'Your data export request has been received. We will email you when it is ready.' };
	}

	/**
	 * Erasure request.
	 *
	 * SEAM, and deliberately NOT an immediate delete: durable business records (orders,
	 * invoices, ledgers) are soft-deleted and retained under the financial/audit windows
	 * (`DEC-DELETE-RETENTION`), so an erasure is a reviewed workflow that anonymizes what
	 * it can and keeps what law requires — never a `deleteMany` triggered by an HTTP call.
	 */
	@Post('erase')
	@HttpCode(HttpStatus.ACCEPTED)
	@ApiOperation({ operationId: 'requestDataErasure', summary: 'Request account erasure (reviewed workflow; seam)' })
	async requestErasure(@Principal() principal: AuthenticatedPrincipal | undefined): Promise<GenericAcceptedResponse> {
		if (!principal) throw new UnauthorizedException('Authentication required');
		return {
			message:
				'Your erasure request has been received. Records we must keep for tax and accounting will be retained as required by law.',
		};
	}

	private async findLatestForGuest(
		request: FastifyRequest,
		consentId: string | undefined,
	): Promise<ConsentEvent | null> {
		const guestHash = this.guestIdHash(request, consentId);
		return guestHash ? this.consent.findLatestForGuest(guestHash) : null;
	}
}
