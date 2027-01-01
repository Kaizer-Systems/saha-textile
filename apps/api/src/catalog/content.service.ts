import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { localized } from './catalog-locale';
import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from './picked-categories';
import { randomUUID } from 'node:crypto';

import {
	ProductQuestion,
	toPublicQuestion,
	type AdminQuestionListQuery,
	type AdminQuestionListResponse,
	FaqEntry,
	type FaqUpdate,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	faqCategories,
	type FaqRepository,
	type NotificationPort,
	type ProductQuestionRepository,
	type ProductRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type WaitingMessage,
} from '@saha-textile/core-domain';

import { shopLink } from '../common/shop-link';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { WaitingMessages, type WaitingMessageOutcome } from '../infra/waiting-messages';
import {
	AUDIT_LOG_REPOSITORY,
	FAQ_REPOSITORY,
	NOTIFICATION_PORT,
	PRODUCT_QUESTION_REPOSITORY,
	PRODUCT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { everyPage } from '../common/every-page';

const emailOf = ({ id }: Pick<ProductQuestion, 'id'>): WaitingMessage => ({
	id: `question_answer:${id}`,
	kind: 'question_answer',
	recordId: id,
	about: {},
});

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
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
		/** The answer's email, written down with the answer. Not optional where the app wires it. */
		@Inject(WaitingMessages) private readonly waiting: WaitingMessages | null = null,
	) {
		waiting?.onSend('question_answer', (message) => this.emailLate(message));
	}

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

	/** Adds an entry, once for one opening of its form. */
	async addFaq(entry: FaqEntry, actorUserId: string | null): Promise<FaqEntry> {
		const { faqs } = this;
		if (!faqs) throw new NotFoundException('FAQ is unavailable');
		return addingOnce(
			this.transactions,
			'faqEntry',
			(context) => this.keepFaq(faqs, entry, [], actorUserId, context),
			({ id }) => ({ id }),
		);
	}

	/** Saves an entry over the copy it was made from: an older one is refused. */
	async saveFaq(
		id: string,
		{ expectedUpdatedAt, ...write }: FaqUpdate,
		actorUserId: string | null,
	): Promise<FaqEntry> {
		const { faqs } = this;
		if (!faqs) throw new NotFoundException('FAQ is unavailable');
		return this.transactions.withTransaction(async (context) => {
			const stored = await faqs.findById(id);
			if (!stored) throw new NotFoundException(codedRefusal('question_not_found', 'FAQ entry not found', 'id'));
			refuseOlderCopy(expectedUpdatedAt, stored.updatedAt ?? null);
			const displayOrder = write.displayOrder ?? stored.displayOrder;
			const next = FaqEntry.parse({ ...stored, ...write, displayOrder });
			return this.keepFaq(faqs, next, stored.categoryIds, actorUserId, context);
		});
	}

	/** Writes an entry with its line in the edit log, in the caller's step. `had` is the categories it named before. */
	private async keepFaq(
		faqs: FaqRepository,
		entry: FaqEntry,
		had: readonly string[],
		actorUserId: string | null,
		context: TransactionContext,
	): Promise<FaqEntry> {
		const { categoryIds } = entry;
		const left = (gone: readonly string[]) => categoryIds.filter((id) => !gone.includes(id));
		// A category deleted before categories were held falls out of the entry here: the form no longer shows it. One
		// the entry comes to name, or the only one it had, is asked for again.
		const saved = await this.picked.holding(
			faqCategories(entry),
			(gone) => (newlyNamed(had, gone).length || !left(gone).length ? pickedCategoryGone('categoryIds') : null),
			(gone) => faqs.save(gone.length ? { ...entry, categoryIds: left(gone) } : entry),
		);
		const { scope, status } = saved;
		await this.record(actorUserId, 'catalog.faq.save', saved.id, { scope, status }, context);
		return saved;
	}

	async removeFaq(id: string, actorUserId: string | null): Promise<void> {
		const { faqs } = this;
		if (!faqs) throw new NotFoundException('FAQ is unavailable');
		await this.transactions.withTransaction(async (context) => {
			await faqs.deleteById(id);
			await this.record(actorUserId, 'catalog.faq.remove', id, {}, context);
		});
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
		return this.transactions.withTransaction(async (context) => {
			const { repo, question } = await this.requireQuestion(questionId);
			const { id, productId } = question;
			await repo.updateStatus(id, 'rejected');
			await this.record(actorUserId, 'catalog.question.reject', id, { productId }, context);
			return { id, status: 'rejected' };
		});
	}

	async removeQuestion(questionId: string, actorUserId: string | null): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			const { repo, question } = await this.requireQuestion(questionId);
			const { id, productId } = question;
			await repo.deleteById(id);
			await this.record(actorUserId, 'catalog.question.remove', id, { productId }, context);
		});
	}

	private async requireQuestion(questionId: string) {
		const repo = this.questions;
		const question = repo ? await repo.findById(questionId) : null;
		if (!repo || !question)
			throw new NotFoundException(codedRefusal('question_not_found', 'Question not found', 'question'));
		return { repo, question };
	}

	async answer(questionId: string, answer: string, actorUserId: string | null) {
		const { questions } = this;
		if (!questions) throw new NotFoundException('Questions are unavailable');
		if (!actorUserId) throw new NotFoundException('Sign in to answer');
		const { saved, firstAnswer } = await this.transactions.withTransaction(async (context) => {
			// Only the first answer emails the asker; correcting an answer later stays quiet. Read in the step, so that of
			// two answers at once one is the first.
			const before = await questions.findById(questionId);
			const answered = await questions.answer({
				questionId,
				answer,
				answeredByUserId: actorUserId,
				answeredAt: new Date().toISOString(),
			});
			if (!answered)
				throw new NotFoundException(codedRefusal('question_not_found', 'Question not found', 'question'));
			const { id, productId } = answered;
			await this.record(actorUserId, 'catalog.question.answer', id, { productId }, context);
			const firstAnswer = before?.status !== 'answered';
			if (firstAnswer) await this.waiting?.keep(emailOf(answered), context);
			return { saved: answered, firstAnswer };
		});
		return {
			id: saved.id,
			status: saved.status,
			emailStatus: firstAnswer ? await this.emailNow(saved) : ('not_sent' as const),
		};
	}

	/** The email right after the answer. The answer stands whatever happens here; a fault of our own leaves it to the round. */
	private async emailNow(question: ProductQuestion): Promise<'sent' | 'not_sent'> {
		try {
			const outcome = await this.email(question);
			if (outcome !== 'held') await this.waiting?.done(emailOf(question).id);
			return outcome === 'no_page' ? 'not_sent' : 'sent';
		} catch {
			return 'not_sent';
		}
	}

	/** An email a stopped server left behind. Nothing goes once the question was hidden or deleted. */
	private async emailLate({ recordId }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const question = await this.questions?.findById(recordId);
		if (question?.status !== 'answered') return 'done';
		return (await this.email(question)) === 'held' ? 'held' : 'done';
	}

	/** One email per question, whichever copy sends it. */
	private async email(question: ProductQuestion): Promise<'sent' | 'held' | 'no_page'> {
		const { notifications } = this;
		// A product deleted since the question was asked has no page to read the answer on, so no email goes.
		const product = notifications && (await this.products.findById(question.productId, 'admin'));
		if (!product) return 'no_page';
		const { status } = await notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'product_question_answered',
			destination: question.askerEmail,
			userId: question.userId ?? undefined,
			idempotencyKey: `question-answer:${question.id}`,
			// What the template reads. Copied values, kept as issued on purpose: the product's name (in English, as the
			// email's own words are), the question as asked and the page's address at the answer; a later rename never
			// changes an email already sent. The asker's language is not kept, so the page opens in English, where the
			// shop's language switch is.
			variables: {
				product_name: product.title.en,
				question: question.question,
				product_url: shopLink(this.config?.media.shopOrigin, 'en', `/product/${product.slug}`),
			},
		});
		return status === 'queued' ? 'held' : 'sent';
	}

	private async record(
		actorUserId: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		/** The step's own transaction, so that the save and its line are kept together. */
		context: TransactionContext,
	): Promise<void> {
		await this.audit?.append(
			{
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
			},
			context,
		);
	}
}
