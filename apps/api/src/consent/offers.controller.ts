import { Body, Controller, HttpCode, HttpStatus, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	NewsletterConfirmRequest,
	type NewsletterConfirmResult,
	NewsletterSubscribeRequest,
	type NewsletterSubscribeResult,
	OffersLinkRequest,
	type OffersLinkStatus,
	type OffersRestoreResult,
	OffersResumeRequest,
	OffersStopRequest,
	type OffersStopResult,
	OffersUndoRequest,
} from '@saha-textile/contracts';
import type { FastifyRequest } from 'fastify';

import { Principal } from '../auth/ownership';
import { type AuthenticatedPrincipal, BindsToPerson, Public } from '../auth/session.guard';
import { CatalogRateLimit } from '../catalog/catalog-rate-limit';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { MarketingConsentService } from './marketing-consent.service';
import { NewsletterService } from './newsletter.service';
import { consentMeta } from './request-meta';

/**
 * The stop page's personal links (consent brief, approved 23 Dec 2026). Public: the link itself proves it came to this
 * person, so no sign-in. Opening a link changes nothing (the page posts it after it opens, so mail systems that only
 * fetch links stop nobody); Confirm, Undo and Turn back on each write one history row. Every call is counted in the
 * shared limit store, so too many tries from one place are told to wait whichever server answers.
 */
@ApiTags(API_TAGS.privacy)
@Controller('offers')
export class OffersController {
	constructor(
		private readonly consents: MarketingConsentService,
		private readonly limits: CatalogRateLimit,
	) {}

	@Post('link')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'readOffersLink', summary: 'What a personal stop link would stop (changes nothing)' })
	async link(
		@Body(new ZodValidationPipe(OffersLinkRequest)) body: OffersLinkRequest,
		@Req() request: FastifyRequest,
	): Promise<OffersLinkStatus> {
		await this.limits.enforce('offers_link', { ip: request.ip });
		return this.consents.linkStatus(body.token);
	}

	@Post('stop')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'stopOffersByLink', summary: 'Stop offers by this channel, or all offers' })
	async stop(
		@Body(new ZodValidationPipe(OffersStopRequest)) body: OffersStopRequest,
		@Req() request: FastifyRequest,
	): Promise<OffersStopResult> {
		await this.limits.enforce('offers_link', { ip: request.ip });
		return this.consents.stopByLink(body, consentMeta(request, body));
	}

	@Post('undo')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'undoOffersStop', summary: 'Turn back on exactly what a stop turned off' })
	async undo(
		@Body(new ZodValidationPipe(OffersUndoRequest)) body: OffersUndoRequest,
		@Req() request: FastifyRequest,
	): Promise<OffersRestoreResult> {
		await this.limits.enforce('offers_link', { ip: request.ip });
		return this.consents.undo(body.undoToken, consentMeta(request, body));
	}

	@Post('resume')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'resumeOffersByLink', summary: 'Turn offers by this channel back on' })
	async resume(
		@Body(new ZodValidationPipe(OffersResumeRequest)) body: OffersResumeRequest,
		@Req() request: FastifyRequest,
	): Promise<OffersRestoreResult> {
		await this.limits.enforce('offers_link', { ip: request.ip });
		return this.consents.resume(body.token, consentMeta(request, body));
	}

	/**
	 * RFC 8058 one-click: a mail app's own Unsubscribe button posts here (`List-Unsubscribe=One-Click`, form encoded) and
	 * email offers stop straight away. The link is the email's own stop link, given in the address.
	 */
	@Post('one-click')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'oneClickUnsubscribe', summary: 'A mail app’s one-click Unsubscribe (RFC 8058)' })
	async oneClick(
		@Query(new ZodValidationPipe(OffersLinkRequest)) query: OffersLinkRequest,
		@Req() request: FastifyRequest,
	): Promise<void> {
		await this.limits.enforce('offers_link', { ip: request.ip });
		await this.consents.oneClick(query.token);
	}
}

/**
 * The newsletter box and popup, and the guest's confirm link (consent brief, question 2 B). Public; signed in, the
 * account's own email is used. A guest's subscription is counted per address and per network, because each sends an
 * email; the answer is the same whatever the address.
 */
@ApiTags(API_TAGS.privacy)
@Controller('newsletter')
export class NewsletterController {
	constructor(
		private readonly newsletter: NewsletterService,
		private readonly limits: CatalogRateLimit,
	) {}

	@Post('subscribe')
	@Public()
	@BindsToPerson()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'subscribeNewsletter', summary: 'Join the newsletter (a guest gets a confirm link)' })
	async subscribe(
		@Body(new ZodValidationPipe(NewsletterSubscribeRequest)) body: NewsletterSubscribeRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	): Promise<NewsletterSubscribeResult> {
		await this.limits.enforce('newsletter_subscribe', {
			identifier: principal?.userId ?? body.email?.trim().toLowerCase() ?? '',
			ip: request.ip,
		});
		return this.newsletter.subscribe(body, principal?.userId ?? null, consentMeta(request, body));
	}

	@Post('confirm')
	@Public()
	@HttpCode(HttpStatus.OK)
	@ApiOperation({ operationId: 'confirmNewsletter', summary: 'A guest’s confirm link: email offers on' })
	async confirm(
		@Body(new ZodValidationPipe(NewsletterConfirmRequest)) body: NewsletterConfirmRequest,
		@Req() request: FastifyRequest,
	): Promise<NewsletterConfirmResult> {
		await this.limits.enforce('offers_link', { ip: request.ip });
		return this.newsletter.confirm(body.token, consentMeta(request));
	}
}
