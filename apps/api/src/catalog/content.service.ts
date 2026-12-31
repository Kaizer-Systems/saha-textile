import { ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';

import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { localized } from './catalog-locale';
import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from './picked-categories';
import { randomUUID } from 'node:crypto';

import {
	ProductQuestion,
	toPublicQuestion,
	type AdminQuestionListQuery,
	type AdminQuestionListResponse,
	type FaqEntry,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	faqCategories,
	type FaqRepository,
	type NotificationPort,
	type ProductQuestionRepository,
	type ProductRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import {
	AUDIT_LOG_REPOSITORY,
	FAQ_REPOSITORY,
	NOTIFICATION_PORT,
	PRODUCT_QUESTION_REPOSITORY,
	PRODUCT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { everyPage } from '../common/every-page';

@Injectable()
export class ContentService {
	constructor(
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		@Optional() @Inject(FAQ_REPOSITORY) private readonly faqs: FaqRepository | null = null,
		@Optional()
		@Inject(PRODUCT_QUESTION_REPOSITORY)
		private readonly questions: ProductQuestionRepository | null = null,
		@Optional() @Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort | null = null,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		/** The shop's address, for the answer email's link to the product page; last, as it is optional. */
		@Optional() @Inject(APP_CONFIG) private readonly config: AppConfig | null = null,
		/** Not optional where the app wires it. */
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	async publicFaq(input: { productId?: string; categoryId?: string }) {
		if (!this.faqs) return [];
		const rows = await this.faqs.resolveForSurface({
			productId: input.productId,
			categoryIds: input.categoryId ? [input.categoryId] : [],
		});
		return rows.map((row) => ({
			id: row.id,
			question: row.question,
			answer: row.answer,
		}));
	}

	/** Every entry in one page: the admin's list has no pages of its own. */
	async adminFaq() {
		const { faqs } = this;
		const items = faqs ? await everyPage((page) => faqs.list({ audience: 'admin', ...page })) : [];
		return { items, total: items.length, page: 1, pageSize: items.length };
	}

	/**
	 * Adds an entry or changes one. `held` is the signed-in person's permissions when a person is saving (the route
	 * passes them): an entry that is not stored yet needs Add FAQs, a stored one needs Edit FAQs. A caller that is
	 * not a person (a script) passes none and is not asked.
	 */
	async saveFaq(entry: FaqEntry, actorUserId: string | null, held?: readonly string[]) {
		const { faqs } = this;
		if (!faqs) throw new NotFoundException('FAQ is unavailable');
		const stored = await faqs.findById(entry.id);
		if (held) {
			const needs = stored ? 'faq.edit' : 'faq.create';
			if (!held.includes(needs)) throw new ForbiddenException('Insufficient permissions');
		}
		const { categoryIds } = entry;
		const left = (gone: readonly string[]) => categoryIds.filter((id) => !gone.includes(id));
		// A category deleted before categories were held falls out of the entry here: the form no longer shows it. One the
		// entry comes to name, or the only one it had, is asked for again.
		const saved = await this.picked.holding(
			faqCategories(entry),
			(gone) =>
				newlyNamed(stored?.categoryIds ?? [], gone).length || !left(gone).length
					? pickedCategoryGone('categoryIds')
					: null,
			(gone) => faqs.save(gone.length ? { ...entry, categoryIds: left(gone) } : entry),
		);
		await this.record(actorUserId, 'catalog.faq.save', saved.id, { scope: saved.scope, status: saved.status });
		return saved;
	}

	async removeFaq(id: string, actorUserId: string | null): Promise<void> {
		if (!this.faqs) throw new NotFoundException('FAQ is unavailable');
		await this.faqs.deleteById(id);
		await this.record(actorUserId, 'catalog.faq.remove', id, {});
	}

	async publicQuestions(productSlug: string) {
		if (!this.questions || !productSlug) return [];
		const product = await this.products.findBySlug(productSlug, 'public');
		if (!product) return [];
		const page = await this.questions.listAnsweredForProduct(product.id, { page: 1, pageSize: 50 });
		return page.items.map(toPublicQuestion);
	}

	async ask(
		body: { productSlug: string; question: string; askerName: string; askerEmail: string; isAnonymous: boolean },
		userId: string | null,
	) {
		const { questions } = this;
		if (!questions) throw new NotFoundException('Questions are unavailable');
		const product = await this.products.findBySlug(body.productSlug, 'public');
		if (!product) throw new NotFoundException(codedRefusal('product_not_found', 'Product not found', 'product'));
		const question: ProductQuestion = ProductQuestion.parse({
			id: `q_${randomUUID()}`,
			productId: product.id,
			question: body.question,
			userId,
			askerName: body.askerName,
			askerEmail: body.askerEmail,
			isAnonymous: body.isAnonymous,
			status: 'pending',
		});
		const { id } = await addingOnce(
			this.transactions,
			'productQuestion',
			async () =>
				// Asked in the same words before and still waiting: the first one stands for both.
				(await questions.findPendingDuplicate({
					productId: product.id,
					askerEmail: body.askerEmail,
					question: body.question,
				})) ?? (await questions.create(question)),
			(asked) => ({ id: asked.id }),
		);
		return { id, status: 'pending' as const };
	}

	/** The moderation list: one status tab, optional words, newest first, with each product's name. */
	async adminQuestions(query: AdminQuestionListQuery): Promise<AdminQuestionListResponse> {
		const page = await this.questions?.list({
			status: query.status,
			search: query.search || undefined,
			page: query.page,
			pageSize: query.pageSize,
		});
		if (!page) return { items: [], total: 0, page: query.page, pageSize: query.pageSize };
		const ids = [...new Set(page.items.map((item) => item.productId))];
		const products = new Map(
			(await Promise.all(ids.map((id) => this.products.findById(id, 'admin')))).flatMap((product) =>
				product ? [[product.id, product] as const] : [],
			),
		);
		return {
			items: page.items.map((question) => {
				const product = products.get(question.productId);
				return {
					question,
					productName: product ? localized(product.title) : null,
					productSlug: product?.slug ?? null,
				};
			}),
			total: page.total,
			page: page.page,
			pageSize: page.pageSize,
		};
	}

	/** Hides a question for good; it stays on record for the admin. */
	async reject(questionId: string, actorUserId: string | null): Promise<{ id: string; status: 'rejected' }> {
		const { repo, question } = await this.requireQuestion(questionId);
		await repo.updateStatus(question.id, 'rejected');
		await this.record(actorUserId, 'catalog.question.reject', question.id, { productId: question.productId });
		return { id: question.id, status: 'rejected' };
	}

	async removeQuestion(questionId: string, actorUserId: string | null): Promise<void> {
		const { repo, question } = await this.requireQuestion(questionId);
		await repo.deleteById(question.id);
		await this.record(actorUserId, 'catalog.question.remove', question.id, { productId: question.productId });
	}

	private async requireQuestion(questionId: string) {
		const repo = this.questions;
		const question = repo ? await repo.findById(questionId) : null;
		if (!repo || !question)
			throw new NotFoundException(codedRefusal('question_not_found', 'Question not found', 'question'));
		return { repo, question };
	}

	async answer(questionId: string, answer: string, actorUserId: string | null) {
		if (!this.questions) throw new NotFoundException('Questions are unavailable');
		if (!actorUserId) throw new NotFoundException('Sign in to answer');
		// Only the first answer emails the asker; correcting an answer later stays quiet.
		const firstAnswer = (await this.questions.findById(questionId))?.status !== 'answered';
		const saved = await this.questions.answer({
			questionId,
			answer,
			answeredByUserId: actorUserId,
			answeredAt: new Date().toISOString(),
		});
		if (!saved) throw new NotFoundException(codedRefusal('question_not_found', 'Question not found', 'question'));
		await this.record(actorUserId, 'catalog.question.answer', saved.id, { productId: saved.productId });
		let emailStatus: 'sent' | 'not_sent' = 'not_sent';
		if (this.notifications && firstAnswer) {
			try {
				// A product deleted since the question was asked has no page to read the answer on, so no email goes.
				const product = await this.products.findById(saved.productId, 'admin');
				if (product) {
					await this.notifications.send({
						channel: 'email',
						category: 'transactional',
						templateKey: 'product_question_answered',
						destination: saved.askerEmail,
						userId: saved.userId ?? undefined,
						idempotencyKey: `question-answer:${saved.id}`,
						// What the template reads. Copied values, kept as issued on purpose: the product's name (in
						// English, as the email's own words are), the question as asked and the page's address at the
						// answer; a later rename never changes an email already sent. The asker's language is not kept,
						// so the page opens in English, where the shop's language switch is.
						variables: {
							product_name: product.title.en,
							question: saved.question,
							product_url: shopLink(this.config?.media.shopOrigin, 'en', `/product/${product.slug}`),
						},
					});
					emailStatus = 'sent';
				}
			} catch {
				emailStatus = 'not_sent';
			}
		}
		return { id: saved.id, status: saved.status, emailStatus };
	}

	private async record(
		actorUserId: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
	): Promise<void> {
		await this.audit?.append({
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'catalog',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		});
	}
}
