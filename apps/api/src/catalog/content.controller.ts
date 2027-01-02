import { randomUUID } from 'node:crypto';

import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AdminQuestionListQuery,
	AnswerWrite,
	FaqEntry,
	FaqUpdate,
	FaqWrite,
	QuestionWrite,
} from '@saha-textile/contracts';
import type { FastifyRequest } from 'fastify';

import { Principal } from '../auth/ownership';
import {
	Audience,
	BindsToPerson,
	Public,
	RequirePermissions,
	type AuthenticatedPrincipal,
} from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { CatalogRateLimit } from './catalog-rate-limit';
import { ContentService } from './content.service';
import { NotPlaceBound } from '../locations/place.decorator';

@ApiTags(API_TAGS.catalog)
@Controller('catalog/faq')
export class FaqController {
	constructor(private readonly content: ContentService) {}

	@Public()
	@Get()
	@Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
	@ApiOperation({ operationId: 'catalogFaq', summary: 'Live FAQ entries for one page' })
	list(@Query('productId') productId?: string, @Query('categoryId') categoryId?: string) {
		return this.content.publicFaq({ productId, categoryId });
	}
}

@ApiTags(API_TAGS.catalog)
@Audience('admin')
@NotPlaceBound('FAQs belong to the shop’s pages, the same for every location')
@Controller('admin/catalog/faq')
export class AdminFaqController {
	constructor(private readonly content: ContentService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('faq.index')
	@ApiOperation({ operationId: 'adminListFaq', summary: 'Every FAQ entry, any status' })
	list() {
		return this.content.adminFaq();
	}

	@Delete(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('faq.destroy')
	@ApiOperation({ operationId: 'adminRemoveFaq', summary: 'Delete one FAQ entry' })
	remove(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.content.removeFaq(id, principal?.userId ?? null);
	}

	@Post()
	@AddsOnce('faqEntry', (_, { id }) => ({ id }))
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('faq.create')
	@ApiOperation({ operationId: 'adminAddFaq', summary: 'Add an FAQ entry' })
	async add(
		@Body(new ZodValidationPipe(FaqWrite)) body: FaqWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		const entry = FaqEntry.parse({ ...body, id: `faq_${randomUUID()}` });
		const { id } = await this.content.addFaq(entry, principal?.userId ?? null);
		return { id };
	}

	@Post(':id')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('faq.edit')
	@ApiOperation({ operationId: 'adminSaveFaq', summary: 'Save one FAQ entry' })
	save(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(FaqUpdate)) body: FaqUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.content.saveFaq(id, body, principal?.userId ?? null);
	}
}

@ApiTags(API_TAGS.catalog)
@Controller('catalog/questions')
export class QuestionsController {
	constructor(
		private readonly content: ContentService,
		private readonly limits: CatalogRateLimit,
	) {}

	@Public()
	@Get()
	@Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
	@ApiOperation({ operationId: 'catalogQuestions', summary: 'Answered questions for one product' })
	list(@Query('productSlug') productSlug = '') {
		return this.content.publicQuestions(productSlug);
	}

	@Public()
	@BindsToPerson()
	@Post()
	// A visitor's second answer says that the question waits, and not which one it is.
	@AddsOnce('productQuestion', (_, { id, principal }) => ({ ...(principal ? { id } : {}), status: 'pending' }))
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ operationId: 'askProductQuestion', summary: 'Ask a product question' })
	async ask(
		@Body(new ZodValidationPipe(QuestionWrite)) body: QuestionWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Req() request: FastifyRequest,
	) {
		await this.limits.enforce('product_question', {
			identifier: principal?.userId ?? body.askerEmail.toLowerCase(),
			ip: request.ip,
		});
		return this.content.ask(body, principal?.userId ?? null);
	}
}

@ApiTags(API_TAGS.catalog)
@Audience('admin')
@NotPlaceBound('shoppers’ questions belong to products, not to a location')
@Controller('admin/catalog/questions')
export class AdminQuestionsController {
	constructor(private readonly content: ContentService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('question_and_answer.index')
	@ApiOperation({ operationId: 'adminListQuestions', summary: 'Product questions, filtered and paged' })
	list(@Query(new ZodValidationPipe(AdminQuestionListQuery)) query: AdminQuestionListQuery) {
		return this.content.adminQuestions(query);
	}

	@Post(':id/reject')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('question_and_answer.edit')
	@ApiOperation({ operationId: 'adminRejectQuestion', summary: 'Reject a product question' })
	reject(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.content.reject(id, principal?.userId ?? null);
	}

	@Delete(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('question_and_answer.destroy')
	@ApiOperation({ operationId: 'adminRemoveQuestion', summary: 'Delete a product question' })
	remove(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.content.removeQuestion(id, principal?.userId ?? null);
	}

	@Post(':id/answer')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('question_and_answer.edit')
	@ApiOperation({ operationId: 'adminAnswerQuestion', summary: 'Answer a product question and publish it' })
	answer(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AnswerWrite)) body: AnswerWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.content.answer(id, body.answer, principal?.userId ?? null);
	}
}
